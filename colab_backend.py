import os
from typing import List, Dict
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
import uvicorn
from sentence_transformers import SentenceTransformer
import chromadb
from chromadb.config import Settings

app = FastAPI()

print("Загрузка модели эмбеддингов SentenceTransformer...")
model = SentenceTransformer("all-MiniLM-L6-v2")

persist_dir = "/content/chroma_db" if os.path.exists("/content") else "./chroma_db"
chroma_client = chromadb.PersistentClient(path=persist_dir)

collection_name = "code_base"
try:
    chroma_client.delete_collection(name=collection_name)
except Exception:
    pass
collection = chroma_client.create_collection(name=collection_name)

class IndexFile(BaseModel):
    path: str
    content: str

class IndexRequest(BaseModel):
    files: List[IndexFile]

@app.get("/health")
def health():
    return {"status": "ok", "message": "ML microservice is healthy."}

def chunk_code(file_path: str, code: str, chunk_size: int = 15, overlap: int = 5) -> List[Dict]:
    lines = code.split("\n")
    total_lines = len(lines)
    chunks = []
    
    if total_lines <= chunk_size:
        chunks.append({
            "path": file_path,
            "start_line": 1,
            "end_line": total_lines,
            "content": code
        })
        return chunks

    start = 0
    while start < total_lines:
        end = min(start + chunk_size, total_lines)
        chunk_lines = lines[start:end]
        chunk_content = "\n".join(chunk_lines)
        
        chunks.append({
            "path": file_path,
            "start_line": start + 1,
            "end_line": end,
            "content": chunk_content
        })
        
        start += (chunk_size - overlap)
        if start >= total_lines or end == total_lines:
            break
            
    return chunks

@app.post("/index")
def index_code(req: IndexRequest):
    global collection
    
    try:
        chroma_client.delete_collection(name=collection_name)
        collection = chroma_client.create_collection(name=collection_name)
    except Exception as e:
        print(f"Ошибка пересоздания коллекции: {e}")
        
    all_chunks = []
    
    for file in req.files:
        chunks = chunk_code(file.path, file.content)
        all_chunks.extend(chunks)
        
    if not all_chunks:
        return {"status": "success", "message": "Нет файлов для индексации"}

    texts = [c["content"] for c in all_chunks]
    
    print(f"Генерация эмбеддингов для {len(texts)} чанков...")
    embeddings = model.encode(texts, show_progress_bar=True).tolist()
    
    ids = [f"chunk_{i}" for i in range(len(all_chunks))]
    metadatas = [{
        "path": c["path"],
        "start_line": c["start_line"],
        "end_line": c["end_line"]
    } for c in all_chunks]
    
    collection.add(
        documents=texts,
        embeddings=embeddings,
        metadatas=metadatas,
        ids=ids
    )
    
    print("Индексация успешно завершена!")
    return {
        "status": "success", 
        "message": f"Проиндексировано файлов: {len(req.files)}, чанков: {len(all_chunks)}"
    }

@app.get("/search")
def search(q: str, limit: int = 5):
    if not q:
        raise HTTPException(status_code=400, detail="Запрос не может быть пустым")
        
    query_vector = model.encode([q])[0].tolist()
    
    results = collection.query(
        query_embeddings=[query_vector],
        n_results=limit
    )
    
    matches = []
    if results and "documents" in results and results["documents"]:
        docs = results["documents"][0]
        metadatas = results["metadatas"][0]
        distances = results["distances"][0]
        
        for doc, meta, dist in zip(docs, metadatas, distances):
            score = 1.0 / (1.0 + dist)
            
            matches.append({
                "path": meta["path"],
                "start_line": int(meta["start_line"]),
                "end_line": int(meta["end_line"]),
                "content": doc,
                "score": score
            })
            
    matches.sort(key=lambda x: x["score"], reverse=True)
    return matches

if __name__ == "__main__":
    try:
        import asyncio
        loop = asyncio.get_running_loop()
        
        import threading
        print("Обнаружена среда Jupyter/Colab. Запуск Uvicorn в фоновом потоке...")
        thread = threading.Thread(target=lambda: uvicorn.run(app, host="0.0.0.0", port=8000), daemon=True)
        thread.start()
        print("FastAPI успешно запущен на http://localhost:8000 в фоновом режиме!")
    except RuntimeError:
        uvicorn.run(app, host="0.0.0.0", port=8000)
