import os
import json
from google import genai
from dotenv import load_dotenv

load_dotenv()
API_KEY = os.getenv("GEMINI_API_KEY")
GENERATION_MODEL = os.getenv("GENERATION_MODEL") or os.getenv("GEMINI_MODEL") or "gemini-2.5-flash"

if not API_KEY:
    raise RuntimeError("GEMINI_API_KEY is not set in environment for ai-agent")

client = genai.Client(api_key=API_KEY)


def generate_path(user_goal: str, courses: list) -> dict:
    valid_ids = {str(c.get("id")) for c in (courses or []) if c.get("id")}
    courses_str = "\n".join([
        f"- ID: {c.get('id')}, Title: {c.get('title') or ''}, Subject: {c.get('subject') or ''}, Grade: {c.get('grade') or ''}, Desc: {(c.get('description') or '')[:100]}"
        for c in (courses or [])
    ])

    prompt = f"""
You are an expert Academic Advisor at BrainBoost.

User Goal: "{user_goal}"

Available Courses in Database:
{courses_str}

Task:
1. Analyze the user's goal.
2. Select the most relevant courses ONLY from the "Available Courses" list above.
3. Order them logically (Foundation -> Advanced).
4. Provide a short reason why each course fits the goal.

Output format: JSON ONLY.
{{
    "advice": "A short encouraging paragraph addressing the student directly.",
    "recommended_courses": [
        {{
            "course_id": "ID_FROM_LIST_ABOVE",
            "reason": "Why this course is needed."
        }}
    ]
}}
    """.strip()

    try:
        resp = client.models.generate_content(
            model=GENERATION_MODEL,
            contents=prompt,
            config={"response_mime_type": "application/json"},
        )
        data = json.loads(resp.text or "{}")
        advice = str(data.get("advice") or "").strip()
        recs = []
        for item in (data.get("recommended_courses") or []):
            if not isinstance(item, dict):
                continue
            cid = str(item.get("course_id") or "")
            if cid in valid_ids:
                recs.append({
                    "course_id": cid,
                    "reason": str(item.get("reason") or "").strip(),
                })
        return {"advice": advice, "recommended_courses": recs}
    except Exception as e:
        print("[LearningPathAgent] Error:", e)
        return {"advice": "Sorry, I couldn't generate a path right now.", "recommended_courses": []}
