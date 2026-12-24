const Course = require("../models/Course");
const { extractTextFromDocUrl } = require("./docTextService");
const { aiPost, aiDelete } = require("./aiAgentClient");
const socketService = require("./socketService");

const MAX_LESSON_CHARS = 16000;

/**
 * Combines lesson text from AI slides and/or uploaded document URL using one
 * consistent character limit across ingestion, chat fallback, and flashcards.
 */
async function buildLessonText({ docUrl, aiSlides } = {}) {
  const parts = [];

  if (Array.isArray(aiSlides) && aiSlides.length > 0) {
    const slidesText = aiSlides
      .map(
        (s) =>
          `Slide ${s.index || ""}: ${s.title || ""}\n${(s.bullets || []).join(". ")}\n${s.ttsText || ""}`
      )
      .join("\n\n")
      .trim();
    if (slidesText) parts.push(slidesText);
  }

  if (docUrl) {
    try {
      const raw = ((await extractTextFromDocUrl(docUrl)) || "").trim();
      if (raw) parts.push(raw);
    } catch (e) {
      console.warn("[RAGIngestion] Document extraction failed:", e.message);
    }
  }

  const combined = parts.join("\n\n").trim();
  return combined.length > MAX_LESSON_CHARS
    ? combined.slice(0, MAX_LESSON_CHARS)
    : combined;
}

/**
 * Eagerly indexes every eligible lesson of a published course into ChromaDB
 * and pre-generates cached flashcards so student AI actions respond instantly.
 */
async function ingestCourseForAI(courseId) {
  const idStr = String(courseId);
  let course;
  try {
    course = await Course.findById(idStr);
    if (!course) return;
  } catch (err) {
    console.error("[RAGIngestion] Failed to load course:", err.message);
    return;
  }

  const targets = [];
  (course.sections || []).forEach((sec, secIdx) => {
    (sec.lessons || []).forEach((lesson, lessonIdx) => {
      if (lesson.type !== "quiz") {
        lesson.ragStatus = "processing";
        lesson.ragError = "";
        targets.push({ secIdx, lessonIdx });
      }
    });
  });

  if (targets.length === 0) return;

  course.markModified("sections");
  await course.save();

  let succeeded = 0;
  let failed = 0;

  // Process sequentially to respect Gemini rate limits on multi-lesson courses
  for (const { secIdx, lessonIdx } of targets) {
    const lesson = course.sections[secIdx]?.lessons?.[lessonIdx];
    if (!lesson) continue;

    const lessonId = `${idStr}_${secIdx}-${lessonIdx}`;
    const docUrl = lesson.contentUrl || lesson.originalDocUrl || "";

    try {
      const lessonText = await buildLessonText({
        docUrl: docUrl || null,
        aiSlides: Array.isArray(lesson.aiSlides) ? lesson.aiSlides : [],
      });

      if (!lessonText) {
        lesson.ragStatus = "none";
        lesson.ragError = "No readable text found for indexing.";
        continue;
      }

      const resp = await aiPost(
        "/ingest-lesson",
        {
          course_id: idStr,
          lesson_id: lessonId,
          lesson_title: lesson.title || course.title || "",
          lesson_text: lessonText,
          generate_flashcards: true,
          num_cards: 15,
        },
        90000
      );

      lesson.ragStatus = "ready";
      lesson.ragIndexedAt = new Date();
      lesson.ragError = "";
      if (Array.isArray(resp.data?.flashcards) && resp.data.flashcards.length > 0) {
        lesson.aiFlashcards = resp.data.flashcards;
      }
      succeeded += 1;
    } catch (err) {
      failed += 1;
      lesson.ragStatus = "failed";
      lesson.ragError = err.response?.data?.detail || err.message || "Ingestion failed";
      console.error(`[RAGIngestion] Failed for ${lessonId}:`, lesson.ragError);
    }

    course.markModified("sections");
    await course.save();
  }

  if (failed > 0) {
    await socketService.notifyAdmins({
      title: "AI Indexing Partially Failed",
      message: `Course "${course.title}": ${succeeded} indexed, ${failed} failed. Use Re-index AI to retry.`,
      type: "system",
      link: "/admin",
    });
  }
}

async function cleanupCourseVectors(courseIds = []) {
  for (const cid of courseIds) {
    if (!cid) continue;
    try {
      await aiDelete(`/course-vectors/${encodeURIComponent(String(cid))}`);
    } catch (err) {
      console.warn(`[RAGIngestion] Cleanup vectors failed for ${cid}:`, err.message);
    }
  }
}

module.exports = {
  MAX_LESSON_CHARS,
  buildLessonText,
  ingestCourseForAI,
  cleanupCourseVectors,
};
