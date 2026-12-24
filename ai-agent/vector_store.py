from typing import List, Dict, Optional
import os
from dotenv import load_dotenv
import chromadb

load_dotenv()

CHROMA_PERSIST_DIR = os.getenv("CHROMA_PERSIST_DIR", "./chroma_db")
CHROMA_COLLECTION_NAME = os.getenv("CHROMA_COLLECTION_NAME", "brainboost_lessons")

_client = chromadb.PersistentClient(path=CHROMA_PERSIST_DIR)
_collection = _client.get_or_create_collection(
    name=CHROMA_COLLECTION_NAME,
    metadata={"hnsw:space": "cosine"},
)


def collection_count() -> int:
    return _collection.count()


def delete_lesson_vectors(lesson_id: str) -> None:
    if not lesson_id:
        return
    try:
        _collection.delete(where={"lesson_id": lesson_id})
    except Exception as e:
        print(f"[VectorStore] delete_lesson_vectors error for {lesson_id}:", e)


def delete_course_vectors(course_id: str) -> None:
    if not course_id:
        return
    try:
        _collection.delete(where={"course_id": course_id})
    except Exception as e:
        print(f"[VectorStore] delete_course_vectors error for {course_id}:", e)


def save_lesson_vectors(lesson_id: str, chunks: List[Dict], course_id: Optional[str] = None) -> int:
    """Replace existing chunks for lesson_id and upsert new embeddings into ChromaDB."""
    if not lesson_id or not chunks:
        return 0

    # Remove old chunks first so shorter updated lessons never leave stale trailing chunks
    delete_lesson_vectors(lesson_id)

    derived_course_id = course_id or (lesson_id.split("_", 1)[0] if "_" in lesson_id else "")

    ids = []
    documents = []
    embeddings = []
    metadatas = []

    for ch in chunks:
        idx = ch.get("index")
        text = ch.get("text")
        emb = ch.get("embedding")
        if text is None or emb is None or len(emb) == 0:
            continue

        ids.append(f"{lesson_id}::chunk::{idx}")
        documents.append(text)
        embeddings.append(list(emb))
        metadatas.append(
            {
                "lesson_id": lesson_id,
                "course_id": derived_course_id,
                "chunk_index": int(idx) if idx is not None else 0,
            }
        )

    if not ids:
        return 0

    _collection.upsert(
        ids=ids,
        documents=documents,
        embeddings=embeddings,
        metadatas=metadatas,
    )
    return len(ids)


def has_lesson_vectors(lesson_id: str) -> bool:
    if not lesson_id:
        return False
    try:
        res = _collection.get(where={"lesson_id": lesson_id}, include=[])
        return len(res.get("ids") or []) > 0
    except Exception:
        return False


def query_lesson_vectors(lesson_id: str, query_embedding: List[float], top_k: int = 5) -> List[str]:
    """Use ChromaDB's native HNSW cosine search instead of loading all vectors into Python RAM."""
    if not lesson_id or not query_embedding:
        return []

    try:
        results = _collection.query(
            query_embeddings=[list(query_embedding)],
            where={"lesson_id": lesson_id},
            n_results=max(1, top_k),
            include=["documents"],
        )
    except Exception as e:
        print(f"[VectorStore] query_lesson_vectors error for {lesson_id}:", e)
        return []

    docs_nested = results.get("documents") or []
    if not docs_nested:
        return []
    return [d for d in docs_nested[0] if d]
