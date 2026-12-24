const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const { auth } = require("../middleware/auth");
const Course = require("../models/Course");
const User = require("../models/User");
const { aiPost } = require("../services/aiAgentClient");
const { buildLessonText } = require("../services/ragIngestionService");

function parseLessonCoords(lessonKey) {
  const match = String(lessonKey || "").match(/^(\d+)-(\d+)$/);
  if (!match) return null;
  return { secIdx: parseInt(match[1], 10), lessonIdx: parseInt(match[2], 10) };
}

/**
 * POST /api/learning/flashcards/generate
 * Fast path: returns pre-generated flashcards cached in MongoDB on admin approval.
 * Fallback: extracts lesson text, generates via AI agent, and caches back to MongoDB.
 */
router.post("/generate", auth, async (req, res) => {
  try {
    const { courseId, lessonKey, docUrl, aiSlides, forceRegenerate = false } = req.body || {};

    let courseDoc = null;
    let coords = null;
    let storedLesson = null;

    if (courseId && mongoose.Types.ObjectId.isValid(courseId) && lessonKey) {
      coords = parseLessonCoords(lessonKey);
      if (coords) {
        courseDoc = await Course.findById(courseId);
        storedLesson = courseDoc?.sections?.[coords.secIdx]?.lessons?.[coords.lessonIdx] || null;
      }
    }

    // Instant cached read when flashcards were pre-generated at approval time
    if (
      !forceRegenerate &&
      storedLesson &&
      Array.isArray(storedLesson.aiFlashcards) &&
      storedLesson.aiFlashcards.length > 0
    ) {
      return res.json({ flashcards: storedLesson.aiFlashcards, cached: true });
    }

    const lessonText = await buildLessonText({
      docUrl: docUrl || storedLesson?.contentUrl || storedLesson?.originalDocUrl || null,
      aiSlides:
        Array.isArray(aiSlides) && aiSlides.length > 0
          ? aiSlides
          : storedLesson?.aiSlides || [],
    });

    if (!lessonText) {
      return res.status(400).json({
        message: "Could not find any readable text in this lesson to generate flashcards.",
      });
    }

    const agentResp = await aiPost(
      "/generate-flashcards",
      { lesson_text: lessonText, num_cards: 15 },
      45000
    );

    const flashcards = agentResp.data?.flashcards || [];
    if (!flashcards.length) {
      return res.status(500).json({
        message: "The AI failed to generate flashcards from this content.",
      });
    }

    // Persist generated flashcards so subsequent students get instant responses
    if (courseDoc && storedLesson) {
      storedLesson.aiFlashcards = flashcards;
      courseDoc.markModified("sections");
      await courseDoc.save();
    }

    User.findByIdAndUpdate(req.userId, { $inc: { aiInteractionCount: 1 } }).catch(() => {});

    return res.json({ flashcards, cached: false });
  } catch (err) {
    console.error("[Flashcards] AI Agent Error:", err.response?.data || err.message);
    return res.status(500).json({
      message: "Server error while generating flashcards.",
      error: err.message,
    });
  }
});

module.exports = router;
