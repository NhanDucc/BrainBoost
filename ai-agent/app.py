import os
from typing import Optional
from fastapi import FastAPI, Depends, Header, HTTPException
from pydantic import BaseModel

from lesson_chat_agent import call_lesson_tutor, prepare_lesson_vectors, GENERATION_MODEL, EMBEDDING_MODEL
from slides_agent import generate_slides_for_lesson
from learning_path_agent import generate_path
from grading_agent import grade_essay_logic
from flashcards_agent import generate_flashcards_for_lesson
from vector_store import delete_lesson_vectors, delete_course_vectors, collection_count

INTERNAL_API_KEY = os.getenv("AI_AGENT_INTERNAL_KEY", "").strip()


def verify_internal_key(x_internal_key: Optional[str] = Header(default=None)):
    """Enforce shared secret between Node backend and AI microservice when configured."""
    if not INTERNAL_API_KEY:
        return
    if x_internal_key != INTERNAL_API_KEY:
        raise HTTPException(status_code=401, detail="Unauthorized internal request")


app = FastAPI(title="BrainBoost AI Agent")


# ==== Schemas ====

class SlidesRequest(BaseModel):
    lesson_id: str
    lesson_title: str
    lesson_text: str
    num_slides: int = 8


class SlidesResponse(BaseModel):
    slides: list[dict]


class LessonChatRequest(BaseModel):
    lesson_id: str
    lesson_text: Optional[str] = ""
    history: list[dict] = []
    user_message: str
    lesson_title: Optional[str] = None


class LessonChatResponse(BaseModel):
    answer: str


class IngestLessonRequest(BaseModel):
    course_id: Optional[str] = None
    lesson_id: str
    lesson_title: Optional[str] = ""
    lesson_text: str
    generate_flashcards: bool = False
    num_cards: int = 15


class IngestLessonResponse(BaseModel):
    lesson_id: str
    chunk_count: int
    flashcards: list[dict] = []


class LearningPathRequest(BaseModel):
    user_goal: str
    available_courses: list[dict]


class LearningPathResponse(BaseModel):
    advice: str
    recommended_courses: list[dict]


class GradeEssayRequest(BaseModel):
    question: str
    student_answer: str
    model_answer: Optional[str] = ""
    rubric: Optional[str] = ""


class GradeEssayResponse(BaseModel):
    score: float
    feedback: str
    suggestion: str


class FlashcardRequest(BaseModel):
    lesson_text: str
    num_cards: int = 15


# ==== Health Endpoint (public for container orchestrators) ====

@app.get("/health")
def health():
    return {
        "status": "ok",
        "generation_model": GENERATION_MODEL,
        "embedding_model": EMBEDDING_MODEL,
        "chroma_chunks": collection_count(),
    }


# ==== Protected AI Endpoints ====

@app.post("/generate-slides", response_model=SlidesResponse, dependencies=[Depends(verify_internal_key)])
def generate_slides(req: SlidesRequest):
    try:
        slides = generate_slides_for_lesson(
            lesson_id=req.lesson_id,
            lesson_title=req.lesson_title,
            lesson_text=req.lesson_text,
            num_slides=req.num_slides,
        )
        return {"slides": slides}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Slide generation failed: {e}")


@app.post("/ingest-lesson", response_model=IngestLessonResponse, dependencies=[Depends(verify_internal_key)])
def ingest_lesson(req: IngestLessonRequest):
    if not req.lesson_text or not req.lesson_text.strip():
        raise HTTPException(status_code=400, detail="lesson_text is required")

    chunk_count = prepare_lesson_vectors(
        lesson_id=req.lesson_id,
        lesson_text=req.lesson_text,
        course_id=req.course_id,
    )
    if chunk_count == 0:
        raise HTTPException(status_code=500, detail="Failed to generate lesson embeddings")

    flashcards: list[dict] = []
    if req.generate_flashcards:
        try:
            flashcards = generate_flashcards_for_lesson(req.lesson_text, req.num_cards)
        except Exception as e:
            print(f"[Ingest] Flashcard generation warning for {req.lesson_id}:", e)

    return {
        "lesson_id": req.lesson_id,
        "chunk_count": chunk_count,
        "flashcards": flashcards,
    }


@app.delete("/lesson-vectors/{lesson_id}", dependencies=[Depends(verify_internal_key)])
def api_delete_lesson_vectors(lesson_id: str):
    delete_lesson_vectors(lesson_id)
    return {"deleted": True, "lesson_id": lesson_id}


@app.delete("/course-vectors/{course_id}", dependencies=[Depends(verify_internal_key)])
def api_delete_course_vectors(course_id: str):
    delete_course_vectors(course_id)
    return {"deleted": True, "course_id": course_id}


@app.post("/lesson-chat", response_model=LessonChatResponse, dependencies=[Depends(verify_internal_key)])
def lesson_chat(req: LessonChatRequest):
    answer = call_lesson_tutor(
        lesson_id=req.lesson_id,
        lesson_text=req.lesson_text or "",
        history=req.history,
        user_message=req.user_message,
        lesson_title=req.lesson_title,
    )
    return LessonChatResponse(answer=answer)


@app.post("/generate-learning-path", response_model=LearningPathResponse, dependencies=[Depends(verify_internal_key)])
def generate_learning_path_api(req: LearningPathRequest):
    return generate_path(req.user_goal, req.available_courses)


@app.post("/grade-essay", response_model=GradeEssayResponse, dependencies=[Depends(verify_internal_key)])
def grade_essay_endpoint(req: GradeEssayRequest):
    result = grade_essay_logic(
        req.question,
        req.student_answer,
        req.model_answer or "",
        req.rubric or "",
    )
    return GradeEssayResponse(**result)


@app.post("/generate-flashcards", dependencies=[Depends(verify_internal_key)])
def api_generate_flashcards(req: FlashcardRequest):
    try:
        cards = generate_flashcards_for_lesson(req.lesson_text, req.num_cards)
        return {"flashcards": cards}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Flashcard generation failed: {e}")
