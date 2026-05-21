package main

import (
	"bytes"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

type Settings struct {
	ColabURL    string   `json:"colab_url"`
	ExcludeDirs []string `json:"exclude_dirs"`
}

type IndexFile struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

type IndexRequest struct {
	Files []IndexFile `json:"files"`
}

type ColabSearchMatch struct {
	Path      string  `json:"path"`
	Score     float64 `json:"score"`
	StartLine int     `json:"start_line"`
	EndLine   int     `json:"end_line"`
	Content   string  `json:"content"`
}

type SearchResult struct {
	Path      string  `json:"path"`
	Score     float64 `json:"score"`
	StartLine int     `json:"start_line"`
	EndLine   int     `json:"end_line"`
	Content   string  `json:"content"`
	FullCode  string  `json:"full_code"`
}

const settingsFile = "settings.json"
const defaultColabURL = "http://localhost:8000"

func getSettings() Settings {
	var settings Settings
	data, err := os.ReadFile(settingsFile)
	if err != nil {
		return Settings{
			ColabURL:    "",
			ExcludeDirs: []string{".git", "node_modules", "dist", ".vite", "backend", "frontend"},
		}
	}
	if err := json.Unmarshal(data, &settings); err != nil {
		log.Printf("Error unmarshalling settings: %v", err)
	}
	return settings
}

func saveSettings(settings Settings) error {
	data, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(settingsFile, data, 0644)
}

func main() {
	r := gin.Default()

	r.Use(func(c *gin.Context) {
		c.Writer.Header().Set("Access-Control-Allow-Origin", "*")
		c.Writer.Header().Set("Access-Control-Allow-Credentials", "true")
		c.Writer.Header().Set("Access-Control-Allow-Headers", "Content-Type, Content-Length, Accept-Encoding, X-CSRF-Token, Authorization, accept, origin, Cache-Control, X-Requested-With")
		c.Writer.Header().Set("Access-Control-Allow-Methods", "POST, OPTIONS, GET, PUT, DELETE")

		if c.Request.Method == "OPTIONS" {
			c.AbortWithStatus(204)
			return
		}
		c.Next()
	})

	r.GET("/api/status", handleStatus)
	r.GET("/api/settings", handleGetSettings)
	r.POST("/api/settings", handleSaveSettings)
	r.POST("/api/index", handleIndex)
	r.GET("/api/search", handleSearch)
	r.GET("/api/file", handleGetFile)

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	log.Printf("Starting backend server on port %s...", port)
	if err := r.Run(":" + port); err != nil {
		log.Fatalf("Failed to run server: %v", err)
	}
}

func handleStatus(c *gin.Context) {
	settings := getSettings()
	if settings.ColabURL == "" {
		c.JSON(http.StatusOK, gin.H{
			"status":          "warning",
			"message":         "Colab URL is not configured. Go to settings.",
			"colab_connected": false,
		})
		return
	}

	client := http.Client{Timeout: 5 * time.Second}
	resp, err := client.Get(settings.ColabURL + "/health")
	if err != nil {
		c.JSON(http.StatusOK, gin.H{
			"status":          "error",
			"message":         "Could not connect to Colab API: " + err.Error(),
			"colab_connected": false,
		})
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusOK {
		c.JSON(http.StatusOK, gin.H{
			"status":          "ok",
			"message":         "Successfully connected to Colab ML microservice.",
			"colab_connected": true,
		})
	} else {
		c.JSON(http.StatusOK, gin.H{
			"status":          "warning",
			"message":         "Colab server returned status " + resp.Status,
			"colab_connected": false,
		})
	}
}

func handleGetSettings(c *gin.Context) {
	c.JSON(http.StatusOK, getSettings())
}

func handleSaveSettings(c *gin.Context) {
	var settings Settings
	if err := c.ShouldBindJSON(&settings); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	settings.ColabURL = strings.TrimSuffix(settings.ColabURL, "/")

	if err := saveSettings(settings); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to save settings"})
		return
	}
	c.JSON(http.StatusOK, settings)
}

func handleIndex(c *gin.Context) {
	settings := getSettings()
	if settings.ColabURL == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Colab URL is not configured"})
		return
	}

	wd, err := os.Getwd()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to get current working directory"})
		return
	}
	workspaceRoot := filepath.Dir(filepath.Dir(wd))

	var filesToIndex []IndexFile

	err = filepath.WalkDir(workspaceRoot, func(path string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}

		if d.IsDir() {
			name := d.Name()
			for _, exclude := range settings.ExcludeDirs {
				if name == exclude {
					return filepath.SkipDir
				}
			}
			return nil
		}

		ext := strings.ToLower(filepath.Ext(path))
		validExts := map[string]bool{
			".go": true, ".py": true, ".js": true, ".ts": true,
			".tsx": true, ".jsx": true, ".html": true, ".css": true,
			".json": true, ".md": true,
		}

		if validExts[ext] {
			content, err := os.ReadFile(path)
			if err != nil {
				log.Printf("Skipping unreadable file %s: %v", path, err)
				return nil
			}

			relPath, err := filepath.Rel(workspaceRoot, path)
			if err != nil {
				relPath = path
			}

			filesToIndex = append(filesToIndex, IndexFile{
				Path:    relPath,
				Content: string(content),
			})
		}

		return nil
	})

	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to scan files: " + err.Error()})
		return
	}

	indexReq := IndexRequest{Files: filesToIndex}
	jsonData, err := json.Marshal(indexReq)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to serialize index payload"})
		return
	}

	client := http.Client{Timeout: 120 * time.Second}
	resp, err := client.Post(settings.ColabURL+"/index", "application/json", bytes.NewBuffer(jsonData))
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": "Colab index API connection failed: " + err.Error()})
		return
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		c.JSON(resp.StatusCode, gin.H{"error": "Colab indexing failed: " + string(body)})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"message":      "Successfully scanned and sent files to Colab.",
		"files_count":  len(filesToIndex),
		"colab_result": string(body),
	})
}

func handleSearch(c *gin.Context) {
	query := c.Query("q")
	if query == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Query parameter 'q' is required"})
		return
	}

	settings := getSettings()
	if settings.ColabURL == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Colab URL is not configured"})
		return
	}

	client := http.Client{Timeout: 10 * time.Second}
	reqURL := settings.ColabURL + "/search?q=" + url.QueryEscape(query)
	resp, err := client.Get(reqURL)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": "Colab search API connection failed: " + err.Error()})
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		c.JSON(resp.StatusCode, gin.H{"error": "Colab search failed: " + string(body)})
		return
	}

	var colabMatches []ColabSearchMatch
	if err := json.NewDecoder(resp.Body).Decode(&colabMatches); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to decode Colab search results"})
		return
	}

	wd, err := os.Getwd()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to get current working directory"})
		return
	}
	workspaceRoot := filepath.Dir(filepath.Dir(wd))

	var results []SearchResult
	for _, match := range colabMatches {
		fullPath := filepath.Join(workspaceRoot, match.Path)
		fullCodeBytes, err := os.ReadFile(fullPath)
		fullCode := ""
		if err == nil {
			fullCode = string(fullCodeBytes)
		}

		results = append(results, SearchResult{
			Path:      match.Path,
			Score:     match.Score,
			StartLine: match.StartLine,
			EndLine:   match.EndLine,
			Content:   match.Content,
			FullCode:  fullCode,
		})
	}

	c.JSON(http.StatusOK, results)
}

func handleGetFile(c *gin.Context) {
	filePath := c.Query("path")
	if filePath == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Path parameter is required"})
		return
	}

	wd, err := os.Getwd()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to get current working directory"})
		return
	}
	workspaceRoot := filepath.Dir(filepath.Dir(wd))

	fullPath := filepath.Clean(filepath.Join(workspaceRoot, filePath))
	if !strings.HasPrefix(fullPath, workspaceRoot) {
		c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})
		return
	}

	content, err := os.ReadFile(fullPath)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "File not found: " + err.Error()})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"path":    filePath,
		"content": string(content),
	})
}
