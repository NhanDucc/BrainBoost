const mongoose = require("mongoose");
const Test = require("../models/Test");
const TestResult = require("../models/TestResult");
const User = require('../models/User');
const { badgeEvents } = require('../services/badgeService');
const socketService = require('../services/socketService');
const { aiPost } = require('../services/aiAgentClient');

// ==== Utility & Helper Functions ====

/**
 * Normalizes and formats question data to ensure consistency before saving to the database.
 * Maps incoming raw data into strict schema-compliant objects based on the question type.
 * @param {Object} q - The raw question object.
 * @returns {Object} The sanitized and formatted question object.
 */
function normalizeQuestion(q) {
  const t = (q.type || "mcq").toLowerCase();

  // Handle Multiple Choice Questions (MCQ)
  if (t === "mcq") {
    // Ensure exactly 4 choices exist and are strings
    const choices = Array.isArray(q.choices) && q.choices.length === 4
      ? q.choices.map(c => String(c ?? "").trim())
      : ["", "", "", ""];
    return {
      type: "mcq",
      stem: String(q.stem || "").trim(),
      choices,
      correctIndex: Number.isInteger(q.correctIndex) ? q.correctIndex : null,
      explanation: String(q.explanation || "").trim(),
      points: Number.isFinite(q.points) ? q.points : 1,
    };
  }

  // Handle True/False (Boolean) Questions
  if (t === "tf" || t === "boolean") {
    return {
      type: "boolean",
      stem: String(q.stem || "").trim(),
      // Support alternative field names for boolean answers
      correctBool: (typeof q.correctBool === "boolean")
        ? q.correctBool
        : (typeof q.answerBool === "boolean" ? q.answerBool : null),
      explanation: String(q.explanation || "").trim(),
      points: Number.isFinite(q.points) ? q.points : 1,
    };
  }

  // Handle Short Answer Questions
  if (t === "short_answer") {
    return {
      type: "short_answer",
      stem: String(q.stem || "").trim(),
      modelAnswer: String(q.modelAnswer || "").trim(),
      explanation: String(q.explanation || "").trim(),
      points: Number.isFinite(q.points) ? q.points : 1,
    };
  }

  // Handle Essay Questions (AI Graded)
  return {
    type: "essay",
    stem: String(q.stem || "").trim(),
    modelAnswer: String(q.modelAnswer || "").trim(),
    rubric: String(q.rubric || "").trim(),
    explanation: String(q.explanation || "").trim(),
    points: Number.isFinite(q.points) ? q.points : 1,
  };
}

/**
 * Validates an array of questions at the controller level for early error detection.
 * Ensures required fields are present before attempting database operations.
 * @param {Array} qs - Array of question objects.
 * @returns {String|null} Returns an error message string if invalid, or null if valid.
 */
function validateQuestions(qs) {
  if (!Array.isArray(qs) || qs.length < 1) return "At least 1 question required.";
  for (let i = 0; i < qs.length; i++) {
    const q = qs[i];
    if (!q.stem) return `Question ${i + 1}: stem is required.`;

    // Checks for required fields and proper format based on question type
    if (q.type === "mcq") {
      if (!Array.isArray(q.choices) || q.choices.length !== 4)
        return `Question ${i + 1}: MCQ must have 4 choices.`;
      if (!Number.isInteger(q.correctIndex))
        return `Question ${i + 1}: MCQ correct answer is missing.`;
    }

    if (q.type === "boolean" && typeof q.correctBool !== "boolean") {
      return `Question ${i + 1}: please choose True or False.`;
    }

    if (q.type === "short_answer" && !(q.modelAnswer || "").trim()) {
      return `Question ${i + 1}: Short answer must have a correct model answer.`;
    }
  }
  return null;  // No errors
}

// ==== Test Management Controllers ====

/**
 * * POST /api/tests
 * Creates a new test with validated questions and required metadata.
 * Initializes the test with a "pending" visibility to enforce Admin moderation.
 */
const createTest = async (req, res) => {
  try {
    const p = req.body || {};

    // Validate required top-level metadata
    if (!p.title || !p.grade || !p.subject)
      return res.status(400).json({ message: "Missing required fields." });

    // Normalize and validate the question array
    const questions = (p.questions || []).map(normalizeQuestion);
    const err = validateQuestions(questions);
    if (err) return res.status(400).json({ message: "Invalid question format.", detail: err });

    // Save to database
    const doc = await Test.create({
      title: String(p.title).trim(),
      grade: String(p.grade).trim(),
      subject: p.subject,
      tags: p.tags || [],
      description: p.description || "",
      numQuestions: questions.length,
      questions,
      createdBy: req.userId || null,
      visibility: "pending",
      adminFeedback: ""
    });

    // Notify Admin of a new test pending review
    await socketService.notifyAdmins({
      title: "New Test Pending Review",
      message: `A new online test ("${doc.title}") has been submitted to the system.`,
      type: "system",
      link: `/admin/tests`
    });

    res.status(201).json({ id: doc._id, message: "Created" });
  } catch (err) {
    console.error(err);
    res.status(400).json({ message: "Invalid question format.", error: err.message });
  }
};

/**
 * * GET /api/tests
 * Retrieves tests with server-side pagination, filtering, and optimized attempt counting.
 * If 'mine=1' is passed, it only returns tests created by the logged-in instructor.
 */
const getMyTests = async (req, res) => {
  try {
    const mine = String(req.query.mine || "") === "1";
    const query = {};

    // Filter by the current instructor's ID
    if (mine) {
      if (!req.userId) return res.status(401).json({ message: "Unauthorized" });
      query.createdBy = req.userId; // Dùng trực tiếp, Mongoose sẽ tự động ép kiểu an toàn
    }

    // Extract filtering parameters from the query string
    const { q = "", subject, grade, difficulty, status } = req.query;

    if (subject && subject !== "all") query.subject = subject;
    if (grade && grade !== "All") query.grade = grade;
    if (difficulty && difficulty !== "All") query.tags = { $in: [difficulty] };
    if (status && status !== "All") {
        query.visibility = status.toLowerCase();
    }

    // Case-insensitive regex search for title or description
    if (q) {
      query.$or = [
        { title: { $regex: q, $options: "i" } },
        { description: { $regex: q, $options: "i" } }
      ];
    }

    // Pagination parameters
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 12;
    const skip = (page - 1) * limit;

    const totalItems = await Test.countDocuments(query);
    const totalPages = Math.ceil(totalItems / limit);

    // Fetch tests using lean() for performance
    const tests = await Test.find(query)
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    // Aggregates attempt counts for all fetched tests in a single database call
    const testIds = tests.map(t => t._id);
    const resultCounts = await TestResult.aggregate([
      { $match: { test: { $in: testIds } } },
      { $group: { _id: "$test", count: { $sum: 1 } } }
    ]);

    // Map counts back to the test objects
    const countMap = {};
    resultCounts.forEach(rc => {
      countMap[rc._id.toString()] = rc.count;
    });

    const data = tests.map(t => ({
      ...t,
      attempts: countMap[t._id.toString()] || 0
    }));

    res.json({
      data: data,
      pagination: {
        currentPage: page,
        totalPages: totalPages,
        totalItems: totalItems,
        limit: limit
      }
    });

  } catch (e) {
    console.error("Lỗi getMyTests:", e);
    res.status(500).json({ message: "Server error" });
  }
};

/**
 * * * GET /api/tests/:id
 * Retrieves a single test by ID and verifies that the requester is the test creator or an admin.
 */
const getOneTest = async (req, res) => {
  try {
    // Fetch the test document from the database using the provided ID.
    const t = await Test.findById(req.params.id).lean();
    
    // Return a 404 Not Found error if the test does not exist in the database.
    if (!t) return res.status(404).json({ message: "Not found" });

    // Query the database to get the current user's details.
    const currentUser = await User.findById(req.userId).lean();
    const isAdmin = currentUser?.role === "admin";

    // Authorization check: Evaluate if the requester is allowed to view this test.
    if (String(t.createdBy) !== String(req.userId) && !isAdmin) {
      // Deny access with a 403 Forbidden status if they fail the check.
      return res.status(403).json({ message: "Forbidden" });
    }
    
    res.json(t);
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Server error" });
  }
};

/**
 * * PUT /api/tests/:id
 * Updates an existing test. Checks permissions and validates new questions.
 * Returns the test to a "pending" status to ensure the newly edited content is reviewed.
 */
const updateTest = async (req, res) => {
  try {
    const doc = await Test.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: "Not found" });

    // Authorization check
    if (String(doc.createdBy) !== String(req.userId))
      return res.status(403).json({ message: "Forbidden" });

    const p = req.body || {};
    const questions = Array.isArray(p.questions) ? p.questions.map(normalizeQuestion) : null;
    
    // If questions are provided, validate and update them
    if (questions) {
      const err = validateQuestions(questions);
      if (err) return res.status(400).json({ message: "Invalid question format.", detail: err });
      doc.questions = questions;
      doc.numQuestions = questions.length;
    } else if (typeof p.numQuestions === "number") {
      doc.numQuestions = p.numQuestions;
    }

    // Update metadata fields, falling back to existing values if not provided
    doc.title = p.title ?? doc.title;
    doc.grade = p.grade ?? doc.grade;
    doc.subject = p.subject ?? doc.subject;
    doc.tags = Array.isArray(p.tags) ? p.tags : doc.tags;
    doc.description = p.description ?? doc.description;

    // Handles saving as draft vs submitting for review
    doc.visibility = "pending";if (p.visibility === "draft" || p.visibility === "pending") {
        doc.visibility = p.visibility;
    } else {
        doc.visibility = "pending";
    }
    doc.adminFeedback = "";

    await doc.save();

    // TRIGGER: Notify Admin of course update
    if (doc.visibility === "pending") {
      await socketService.notifyAdmins({
        title: "Test Updated",
        message: `The test "${doc.title}" has been updated and resubmitted for review.`,
        type: "system",
        link: `/admin/tests`
      });
    }

    res.json({ message: "Test updated and submitted for review." });
  } catch (e) {
    console.error(e);
    res.status(400).json({ message: "Invalid question format.", error: e.message });
  }
};

/**
 * * DELETE /api/tests/:id
 * Deletes a test from the database after verifying the user's permissions.
 */
const deleteTest = async (req, res) => {
  try {
    const t = await Test.findById(req.params.id);
    if (!t) return res.status(404).json({ message: "Not found" });
    
    // Authorization check
    if (String(t.createdBy) !== String(req.userId)) {
      return res.status(403).json({ message: "Forbidden" });
    }

    await t.deleteOne();
    res.json({ message: "Deleted" });
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Server error" });
  }
};

// ==== Student Facing Controllers ====

/**
 * * GET /api/public/tests
 * Lists public tests for students to view, with optional filtering by subject and search query.
 * Enforces security by only returning tests with the "published" visibility status.
 */
const listPublicTests = async (req, res) => {
  try {
    const { q = "", subject } = req.query;

    // Core security rule: Only fetch tests that have been approved by an Admin
    const cond = { visibility: "published" };

    // Apply subject filter if provided
    if (subject) cond.subject = subject;

    // Apply search query against title or description (case-insensitive)
    if (q) cond.$or = [
      { title: { $regex: q, $options: "i" } },
      { description: { $regex: q, $options: "i" } },
    ];

    // Fetch and return a lightweight projection of the tests
    const list = await Test.find(cond)
      .select("_id title subject grade numQuestions description tags updatedAt")
      .sort({ updatedAt: -1 })
      .lean();

    res.json(list);
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Server error" });
  }
};

/**
 * * GET /api/public/tests/:id
 * Retrieves a public test by ID for students to take (contains full questions).
 */
const getPublicTestById = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(404).json({ message: "Test not found" });
    }
    const doc = await Test.findOne({ _id: req.params.id, visibility: "published" }).lean();
    if (!doc) return res.status(404).json({ message: "Test not found" });

    // Never leak answer keys, rubrics, or explanations before submission
    const sanitizedQuestions = (doc.questions || []).map((q, idx) => ({
      _id: q._id || `q${idx + 1}`,
      type: q.type,
      stem: q.stem,
      choices: q.type === "mcq" ? q.choices : undefined,
      points: q.points ?? 1,
    }));

    res.json({
      _id: doc._id,
      title: doc.title,
      grade: doc.grade,
      subject: doc.subject,
      tags: doc.tags || [],
      description: doc.description || "",
      numQuestions: doc.numQuestions ?? sanitizedQuestions.length,
      questions: sanitizedQuestions,
      updatedAt: doc.updatedAt,
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Server error" });
  }
};

/**
 * * POST /api/tests/grade-essay
 * Sends a student's essay answer to the external Python AI Agent for grading.
 * Note: This acts as a proxy between the frontend and the AI microservice.
 */
const gradeEssay = async (req, res) => {
  try {
    const { question, student_answer, model_answer, rubric } = req.body;

    if (!question || !student_answer) {
      return res.status(400).json({ message: "Missing info" });
    }

    const aiRes = await aiPost("/grade-essay", {
      question,
      student_answer,
      model_answer: model_answer || "",
      rubric: rubric || "",
    }, 30000);

    if (req.userId) {
      User.findByIdAndUpdate(req.userId, { $inc: { aiInteractionCount: 1 } }).catch(() => {});
    }

    return res.json(aiRes.data);

  } catch (err) {
    console.error("Grade Essay Error:", err.message);
    res.status(500).json({ message: "AI Grading Failed" });
  }
};

/**
 * * POST /api/tests/submit
 * Saves the test result when a student submits their test.
 * Includes background logic to monitor leaderboard changes and send notifications.
 */
const submitTest = async (req, res) => {
  try {
    const { testId, answers = [], timeSpent } = req.body || {};
    if (!testId || !mongoose.Types.ObjectId.isValid(testId)) {
      return res.status(400).json({ message: "Invalid testId" });
    }

    const testDoc = await Test.findOne({ _id: testId, visibility: "published" }).lean();
    if (!testDoc) {
      return res.status(404).json({ message: "Test not found" });
    }

    const testObjectId = testDoc._id;

    // Map client-submitted answers by questionId ("q1", "q2", ...)
    const answerMap = new Map();
    if (Array.isArray(answers)) {
      answers.forEach((a) => {
        if (a && typeof a.questionId === "string") {
          answerMap.set(a.questionId, a.studentAnswer);
        }
      });
    }

    // Authoritative server-side grading (never trust client-supplied scores)
    let correctCount = 0;
    let gradableTotal = 0;
    const gradedAnswers = (testDoc.questions || []).map((q, i) => {
      const questionId = `q${i + 1}`;
      const studentAnswer = answerMap.has(questionId) ? answerMap.get(questionId) : null;

      if (q.type === "essay") {
        return {
          questionId,
          type: "essay",
          studentAnswer: typeof studentAnswer === "string" ? studentAnswer : "",
          isCorrect: null,
          score: null,
        };
      }

      gradableTotal += 1;
      let isCorrect = false;
      if (q.type === "mcq") {
        isCorrect = Number.isInteger(q.correctIndex) && studentAnswer === q.correctIndex;
      } else if (q.type === "boolean") {
        const expectedIdx = q.correctBool ? 0 : 1;
        isCorrect = typeof q.correctBool === "boolean" && studentAnswer === expectedIdx;
      } else if (q.type === "short_answer") {
        const studentText = (typeof studentAnswer === "string" ? studentAnswer : "").trim().toLowerCase();
        const modelText = (q.modelAnswer || "").trim().toLowerCase();
        isCorrect = studentText.length > 0 && studentText === modelText;
      }

      if (isCorrect) correctCount += 1;
      return {
        questionId,
        type: q.type,
        studentAnswer,
        isCorrect,
        score: isCorrect ? (q.points ?? 1) : 0,
      };
    });

    const finalPercent = gradableTotal ? Math.round((correctCount / gradableTotal) * 100) : 0;

    // Fetch Top 10 Leaderboard BEFORE the new submission is saved
    const beforeLeaderboard = await TestResult.aggregate([
      { $match: { test: testObjectId } },
      { $sort: { totalScore: -1, timeSpent: 1, completedAt: 1 } },
      { $group: { _id: "$student", bestScore: { $first: "$totalScore" }, bestTime: { $first: "$timeSpent" } } },
      { $sort: { bestScore: -1, bestTime: 1 } },
      { $limit: 10 }
    ]);

    const rankBefore = {};
    beforeLeaderboard.forEach((user, index) => {
        rankBefore[user._id.toString()] = index + 1;
    });

    const safeTimeSpent = Number.isFinite(Number(timeSpent)) && Number(timeSpent) >= 0
      ? Math.round(Number(timeSpent))
      : 0;

    const newResult = await TestResult.create({
      student: req.userId,
      test: testObjectId,
      answers: gradedAnswers,
      totalScore: correctCount,
      maxScore: gradableTotal,
      finalPercent,
      timeSpent: safeTimeSpent
    });

    badgeEvents.emit('answers_batch_submitted', {
      userId: req.userId,
      subject: testDoc.subject,
      answers: gradedAnswers
    });

    badgeEvents.emit('test_completed', {
        userId: req.userId,
        subject: testDoc.subject,
        percent: finalPercent
    });

    // Fetch Top 10 Leaderboard AFTER the submission is saved
    const afterLeaderboard = await TestResult.aggregate([
      { $match: { test: testObjectId } },
      { $sort: { totalScore: -1, timeSpent: 1, completedAt: 1 } },
      { $group: { _id: "$student", bestScore: { $first: "$totalScore" }, bestTime: { $first: "$timeSpent" } } },
      { $sort: { bestScore: -1, bestTime: 1 } },
      { $limit: 10 }
    ]);

    // BACKGROUND JOB: Check Leaderboard and send notifications
    (async () => {
      try {
        const currentUserStr = req.userId.toString();
        const currentUser = await User.findById(req.userId).select('fullname');
        const afterIds = afterLeaderboard.map(u => u._id.toString());

        for (let i = 0; i < afterLeaderboard.length; i++) {
          const userIdStr = afterLeaderboard[i]._id.toString();
          const newRank = i + 1;
          const oldRank = rankBefore[userIdStr];

          if (oldRank && newRank > oldRank && userIdStr !== currentUserStr) {
            const userDoc = await User.findById(userIdStr);
            const wantsNotif = userDoc?.preferences?.notifyLeaderboard !== false;

            if (userDoc && wantsNotif) {
              await socketService.sendNotification({
                userId: userDoc._id,
                title: 'Leaderboard Rank Dropped',
                message: `${currentUser?.fullname || 'A student'} just beat your score on "${testDoc.title}"! You dropped to Rank #${newRank}.`,
                type: 'leaderboard',
                link: `/tests/${testId}`
              });
            }
          }
        }

        for (const oldUserId in rankBefore) {
          if (!afterIds.includes(oldUserId) && oldUserId !== currentUserStr) {
            const userDoc = await User.findById(oldUserId);
            const wantsNotif = userDoc?.preferences?.notifyLeaderboard !== false;

            if (userDoc && wantsNotif) {
              await socketService.sendNotification({
                userId: userDoc._id,
                title: 'Leaderboard Alert',
                message: `${currentUser?.fullname || 'A student'} pushed you out of the Top 10 on "${testDoc.title}". Try again to reclaim your spot!`,
                type: 'leaderboard',
                link: `/tests/${testId}`
              });
            }
          }
        }
      } catch (error) {
        console.error("[Leaderboard Notification Error]:", error);
      }
    })();

    res.status(201).json(newResult);
  } catch (error) {
    console.error("Submit Test Error:", error);
    res.status(500).json({ message: "Failed to save result" });
  }
};

/**
 * * POST /api/tests/update-grade
 * Updates the AI grade, feedback, and suggestion for a specific essay question in an existing result.
 * Typically called after manual grading trigger from the frontend.
 */
const updateEssayGrade = async (req, res) => {
  try {
    const { resultId, questionIdx, aiData } = req.body;
    if (!resultId || !mongoose.Types.ObjectId.isValid(resultId)) {
      return res.status(400).json({ message: "Invalid resultId" });
    }

    const result = await TestResult.findById(resultId).populate('test', 'subject');
    if (!result) return res.status(404).json({ message: "Result not found" });

    // Ownership check: only the result owner or an admin may update grades
    if (String(result.student) !== String(req.userId) && req.userRole !== "admin") {
      return res.status(403).json({ message: "Forbidden: You cannot modify this result." });
    }

    const targetAnswer = result.answers[questionIdx - 1];
    if (targetAnswer) {
      const clampedScore = Math.max(0, Math.min(10, Number(aiData?.score) || 0));
      targetAnswer.score = clampedScore;
      targetAnswer.isCorrect = clampedScore >= 5;
      targetAnswer.aiFeedback = aiData?.feedback || "";
      targetAnswer.aiSuggestion = aiData?.suggestion || "";

      result.markModified('answers');
      await result.save();

      badgeEvents.emit('essay_graded', {
        userId: result.student,
        subject: result.test?.subject,
        score: clampedScore,
      });

      const student = await User.findById(result.student);
      if (student && student.preferences?.notifyAIGrading) {
        await socketService.sendNotification({
          userId: student._id,
          title: 'AI Grading Completed',
          message: `Your essay for Question ${questionIdx} has been successfully graded. Score: ${clampedScore}/10.`,
          type: 'ai_grading',
          link: `/results/${result._id}`
        });
      }
    }

    res.json({ message: "Grade updated" });
  } catch (error) {
    console.error("Update Grade Error:", error);
    res.status(500).json({ message: "Failed to update grade" });
  }
};

/**
 * * GET /api/tests/public/:id/leaderboard
 * Fetches the top 10 leaderboard for a specific test.
 * Uses MongoDB Aggregation to ensure each student only appears once with their best attempt.
 */
const getTestLeaderboard = async (req, res) => {
  try {
    const testId = new mongoose.Types.ObjectId(req.params.id);

    const leaderboardRaw = await TestResult.aggregate([
      // Filter: Only get results for this specific test
      { $match: { test: testId } },

      // Pre-sort: Highest score first -> Lowest time spent -> Earliest submission date
      { $sort: { totalScore: -1, timeSpent: 1, completedAt: 1 } },

      // Group by User: Because of the pre-sort, using $first grabs their absolute best attempt
      {
        $group: {
          _id: "$student",  // Group by student ID
          bestScore: { $first: "$totalScore" },
          bestTime: { $first: "$timeSpent" },
          maxScore: { $first: "$maxScore" },
          completedAt: { $first: "$completedAt" }
        }
      },

      // Final Sort: Rank the grouped users against each other
      { $sort: { bestScore: -1, bestTime: 1, completedAt: 1 } },

      // Limit: Only return the top 10 performers
      { $limit: 10 },

      // Join: Lookup the "users" collection to get the student's name and avatar
      {
        $lookup: {
          from: "users",
          localField: "_id",
          foreignField: "_id",
          as: "studentInfo"
        }
      },
      
      // Unwind: Flatten the studentInfo array into an object
      { $unwind: "$studentInfo" }
    ]);

    // Map the aggregated raw data into a clean structure for the frontend UI,
    // respecting user privacy preferences for anonymity.
    const leaderboard = leaderboardRaw.map((r, index) => ({
      rank: index + 1,
      user: r.studentInfo.fullname || "Unknown User",
      avatar: r.studentInfo.avatarUrl || "",
      isAnonymous: r.studentInfo.preferences?.isAnonymous || false,
      score: r.bestScore,
      maxScore: r.maxScore,
      timeSpent: r.bestTime,
      date: r.completedAt
    }));

    res.json(leaderboard);
  } catch (error) {
    console.error("Leaderboard Error:", error);
    res.status(500).json({ message: "Failed to fetch leaderboard" });
  }
};

/**
 * * GET /api/tests/results/:resultId
 * Retrieves the detailed results of a completed test (including questions and chosen answers).
 * Ensures students can only view their own test results.
 */
const getTestResultById = async (req, res) => {
  try {
    // Fetch TestResult and populate the original test structure
    const result = await TestResult.findById(req.params.resultId)
      .populate('test')
      .lean();
            
    if (!result) return res.status(404).json({ message: "Result not found" });
        
    // Authorization Check: Only allow the student who took the test to view the results
    if (String(result.student) !== String(req.userId)) {
      return res.status(403).json({ message: "Forbidden: You can only view your own results." });
    }
        
    res.json(result);
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Server error" });
  }
};

/**
 * * POST /api/tests/trigger-ai-grading
 * Triggers the AI grading process as a background job.
 * Allows the user to leave the page while the AI microservice processes the essay.
 */
const triggerAIGrading = async (req, res) => {
  const { resultId, questionIdx } = req.body || {};
  if (!resultId || !mongoose.Types.ObjectId.isValid(resultId)) {
    return res.status(400).json({ message: "Invalid resultId" });
  }

  let result;
  try {
    result = await TestResult.findById(resultId).populate('test');
    if (!result) return res.status(404).json({ message: "Result not found" });

    // Ownership check BEFORE scheduling background AI grading
    if (String(result.student) !== String(req.userId) && req.userRole !== "admin") {
      return res.status(403).json({ message: "Forbidden: You cannot grade this result." });
    }
  } catch (err) {
    console.error("triggerAIGrading lookup error:", err);
    return res.status(500).json({ message: "Server error" });
  }

  res.json({ message: "AI grading started in the background." });

  (async () => {
    try {
      const qIndex = parseInt(questionIdx, 10) - 1;
      const targetAnswer = result.answers[qIndex];
      const originalQuestion = result.test?.questions?.[qIndex];

      if (!targetAnswer || !originalQuestion) return;

      // Record pending state before invoking AI agent
      targetAnswer.gradingStatus = "pending";
      result.markModified("answers");
      await result.save();

      const aiRes = await aiPost("/grade-essay", {
        question: originalQuestion.stem,
        student_answer: targetAnswer.studentAnswer || "",
        model_answer: originalQuestion.modelAnswer || "",
        rubric: originalQuestion.rubric || "",
      }, 30000);

      const aiData = aiRes.data || {};
      const clampedScore = Math.max(0, Math.min(10, Number(aiData.score) || 0));

      targetAnswer.score = clampedScore;
      targetAnswer.isCorrect = clampedScore >= 5;
      targetAnswer.aiFeedback = aiData.feedback || "";
      targetAnswer.aiSuggestion = aiData.suggestion || "";
      targetAnswer.gradingStatus = "done";

      result.markModified('answers');
      await result.save();

      User.findByIdAndUpdate(result.student, { $inc: { aiInteractionCount: 1 } }).catch(() => {});

      badgeEvents.emit('essay_graded', {
        userId: result.student,
        subject: result.test?.subject,
        score: clampedScore,
      });

      const student = await User.findById(result.student);
      if (student && student.preferences?.notifyAIGrading) {
        await socketService.sendNotification({
          userId: student._id,
          title: 'AI Grading Completed',
          message: `Your essay for Question ${questionIdx} in "${result.test.title}" has been graded. Score: ${clampedScore}/10.`,
          type: 'ai_grading',
          link: `/results/${result._id}`
        });
      }
    } catch (err) {
      console.error("Background AI Grading Failed:", err.message);
      try {
        const qIndex = parseInt(questionIdx, 10) - 1;
        if (result?.answers?.[qIndex]) {
          result.answers[qIndex].gradingStatus = "failed";
          result.markModified("answers");
          await result.save();
          await socketService.sendNotification({
            userId: result.student,
            title: "AI Grading Failed",
            message: `Could not grade Question ${questionIdx} in "${result.test?.title || 'your test'}". Please retry.`,
            type: "ai_grading",
            link: `/results/${result._id}`,
          });
        }
      } catch (saveErr) {
        console.error("Failed to record gradingStatus=failed:", saveErr.message);
      }
    }
  })();
};

// ==== Admin Moderation Controllers ====

/**
 * * GET /api/tests/admin/list
 * Admin only route: Retrieves tests based on their approval status (pending, published, rejected).
 * Populates instructor details so admins know who submitted the test content.
 */
const getAdminTests = async (req, res) => {
  try {
    const { status = "pending" } = req.query;
    const tests = await Test.find({ visibility: status })
      .populate('createdBy', 'fullname email')
      .sort({ updatedAt: -1 })
      .lean();
    res.json(tests);
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Server error" });
  }
};

/**
 * * PATCH /api/tests/admin/:id/review
 * Admin only route: Approves or Rejects a test submission.
 * On approval, it cleans the title and archives any previously existing versions of the same test.
 */
const reviewTest = async (req, res) => {
  try {
    const { status, note } = req.body;

    // Prevent invalid statuses from polluting the database
    if (!["published", "rejected"].includes(status)) {
      return res.status(400).json({ message: "Invalid status" });
    }

    const t = await Test.findById(req.params.id);
    if (!t) return res.status(404).json({ message: "Test not found" });

    // Apply moderation decision
    t.visibility = status;
    t.adminFeedback = note || "";   // Store rejection reason (if any)

    // Automation for approved tests
    if (status === "published") {
      // Cleans the "(Draft Edit)" tag from the title
      t.title = t.title.replace(/\s*\(Draft Edit\)/i, "").trim();
            
      // Archive prior live version by parentId first (title match fallback for legacy clones)
      const archiveFilter = t.parentId
        ? { _id: t.parentId, visibility: "published" }
        : { _id: { $ne: t._id }, createdBy: t.createdBy, title: t.title, visibility: "published" };

      await Test.updateMany(archiveFilter, { $set: { visibility: "archived" } });
    }

    await t.save();

    // Send Real-time notification to the Instructor
    const isApproved = status === "published";
    const actionText = isApproved ? 'Test Published' : 'Test Needs Revision';
    const messageText = isApproved 
      ? `Congratulations! Your test "${t.title}" has been approved and is now visible to students.`
      : `Your test "${t.title}" was rejected. Reason: ${note || "Please check the content."}`;

    await socketService.sendNotification({
      userId: t.createdBy, 
      title: `Content Moderation: ${actionText}`,
      message: messageText,
      type: "content", 
      link: `/instructor/tests/${t._id}/edit`
    });

    res.json({ message: `Test ${status}` });
  } catch (e) {
    res.status(500).json({ message: "Server error" });
  }
};

/**
 * * PATCH /api/tests/:id/archive
 * Manually moves a test to the archive to hide it from students without deleting its historical data.
 */
const archiveTest = async (req, res) => {
  try {
    const t = await Test.findById(req.params.id);
    if (!t) return res.status(404).json({ message: "Not found" });
    if (String(t.createdBy) !== String(req.userId)) return res.status(403).json({ message: "Forbidden" });
        
    t.visibility = "archived";
    await t.save();
    res.json({ message: "Test archived successfully" });
  } catch (e) {
    res.status(500).json({ message: "Server error" });
  }
};

/**
 * * POST /api/tests/:id/clone
 * Duplicates a test into a "draft" state, allowing instructors to make safe updates 
 * without affecting the current live version.
 */
const createDraftClone = async (req, res) => {
  try {
    const t = await Test.findById(req.params.id).lean();
    if (!t) return res.status(404).json({ message: "Not found" });
    if (String(t.createdBy) !== String(req.userId)) return res.status(403).json({ message: "Forbidden" });

    // Removes unique IDs and timestamps to create a clean copy
    const { _id, createdAt, updatedAt, ...restData } = t;

    const clonedTest = await Test.create({
      ...restData,
      title: `${t.title} (Draft Edit)`,
      visibility: "draft",
      adminFeedback: "",
      parentId: t.parentId || t._id,
    });
        
    res.status(201).json({ id: clonedTest._id, message: "Draft clone created" });
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Server error" });
  }
};

module.exports = { 
  createTest, getMyTests, getOneTest, updateTest, deleteTest, 
  listPublicTests, getPublicTestById, gradeEssay, submitTest, updateEssayGrade,
  getTestLeaderboard, getTestResultById, triggerAIGrading, getAdminTests, reviewTest,
  archiveTest, createDraftClone, 
};