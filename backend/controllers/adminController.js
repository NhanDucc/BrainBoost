const mongoose = require('mongoose');
const User = require('../models/User');
const Course = require('../models/Course');
const Test = require('../models/Test');
const Enrollment = require('../models/Enrollment');
const TestResult = require('../models/TestResult');
const LessonProgress = require('../models/LessonProgress');
const Notification = require('../models/Notification');
const LessonChatSession = require('../models/LessonChatSession');
const InstructorApplication = require('../models/InstructorApplication');
const socketService = require('../services/socketService');

/**
 * * GET /api/admin/stats
 * Retrieves high-level system statistics and a recent activity feed for the Admin Dashboard.
 */
exports.getDashboardStats = async (req, res) => {
    try {
        // Calculate System KPIs (Key Performance Indicators)
        const totalUsers = await User.countDocuments({ role: 'student' });
        const totalInstructors = await User.countDocuments({ role: 'instructor' });
        const pendingApps = await InstructorApplication.countDocuments({ status: 'pending' });
        const totalContent = (await Course.countDocuments()) + (await Test.countDocuments());

        // Generate Recent Activity Feed (Aggregate the latest data from multiple collections)
        const recentUsers = await User.find().sort({ createdAt: -1 }).limit(3).select('fullname role createdAt');
        const recentTests = await Test.find().sort({ createdAt: -1 }).limit(3).select('title createdBy createdAt').populate('createdBy', 'fullname');
        
        // Map the retrieved data into a unified Activity array
        let activities = [];

        recentUsers.forEach(u => activities.push({
            id: `u_${u._id}`, type: 'user', date: u.createdAt,
            text: `New ${u.role} registered: ${u.fullname}`
        }));

        recentTests.forEach(t => activities.push({
            id: `t_${t._id}`, type: 'test', date: t.createdAt,
            text: `${t.createdBy?.fullname || 'Someone'} created a new test: "${t.title}"`
        }));

        // Sort all activities chronologically (newest first) and keep only the top 5
        activities.sort((a, b) => new Date(b.date) - new Date(a.date));
        const recentActivity = activities.slice(0, 5);

        res.json({
            kpis: { totalUsers, totalInstructors, pendingApps, totalContent },
            recentActivity
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Failed to load admin stats' });
    }
};

// ==== User Management ====

/**
 * * GET /api/admin/users
 * Retrieves a list of all users. Supports searching by name/email and filtering by role.
 */
exports.getAllUsers = async (req, res) => {
    try {
        const { role, search } = req.query;
        const query = {};
        
        // Apply role filter if a specific role is selected
        if (role && role !== 'all') query.role = role;

        // Apply search filter (case-insensitive regex on fullname or email)
        if (search) {
            query.$or = [
                { fullname: { $regex: search, $options: 'i' } },
                { email: { $regex: search, $options: 'i' } }
            ];
        }

        // Fetch users and exclude the password field for security reasons
        const users = await User.find(query).sort({ createdAt: -1 }).select('-password');
        res.json(users);
    } catch (err) {
        res.status(500).json({ message: 'Failed to fetch users' });
    }
};

/**
 * * PATCH /api/admin/users/:id/role
 * Updates a specific user's role (student, instructor, admin).
 */
exports.updateUserRole = async (req, res) => {
    try {
        const { role } = req.body;

        // Validate the provided role
        if (!['student', 'instructor', 'admin'].includes(role)) {
            return res.status(400).json({ message: 'Invalid role' });
        }
        
        // Safety check: Prevent the admin from demoting themselves to avoid losing access
        if (req.params.id === req.userId && role !== 'admin') {
            return res.status(400).json({ message: 'You cannot demote yourself' });
        }

        const user = await User.findByIdAndUpdate(req.params.id, { role }, { new: true }).select('-password');
        res.json({ message: 'User role updated successfully', user });
    } catch (err) {
        res.status(500).json({ message: 'Failed to update user role' });
    }
};

/**
 * DELETE /api/admin/users/:id
 * Permanently deletes a user from the platform.
 */
exports.deleteUser = async (req, res) => {
    try {
        const targetId = req.params.id;
        if (!mongoose.Types.ObjectId.isValid(targetId)) {
            return res.status(400).json({ message: 'Invalid user id' });
        }
        // Safety check: Prevent the admin from deleting their own account
        if (targetId === String(req.userId)) {
            return res.status(400).json({ message: 'You cannot delete your own account' });
        }

        const targetUser = await User.findById(targetId).select('_id role');
        if (!targetUser) {
            return res.status(404).json({ message: 'User not found' });
        }

        // Guard against orphaning published courses or tests owned by this instructor/admin
        const [publishedCourses, publishedTests] = await Promise.all([
            Course.countDocuments({ createdBy: targetId, visibility: 'published' }),
            Test.countDocuments({ createdBy: targetId, visibility: 'published' }),
        ]);
        if (publishedCourses > 0 || publishedTests > 0) {
            return res.status(409).json({
                message: `Cannot delete user with published content (${publishedCourses} courses, ${publishedTests} tests). Archive or reassign them first.`,
            });
        }

        await Promise.all([
            Enrollment.deleteMany({ user: targetId }),
            TestResult.deleteMany({ student: targetId }),
            LessonProgress.deleteMany({ user: targetId }),
            Notification.deleteMany({ user: targetId }),
            LessonChatSession.deleteMany({ userId: targetId }),
        ]);

        await User.findByIdAndDelete(targetId);
        res.json({ message: 'User deleted successfully' });
    } catch (err) {
        console.error('[AdminController] Delete User Error:', err);
        res.status(500).json({ message: 'Failed to delete user' });
    }
};

/**
 * * POST /api/admin/broadcast
 * Handles the transmission of a system-wide broadcast message to all users.
 * Invokes the socket service to emit a real-time notification across the platform.
 * * @param {Object} req - The Express request object containing the broadcast payload (title, message).
 * @param {Object} res - The Express response object.
 */
exports.sendSystemBroadcast = async (req, res) => {
    try {
        // Extract the broadcast content from the incoming request body
        const { title, message } = req.body;
        
        // Trigger the socket service to broadcast the notification to all connected clients
        await socketService.broadcastNotification({
            title,
            message,
            type: 'system' // Tagged as a system-level notification
        });
        
        // Return a success response to the admin client
        res.json({ message: 'System broadcast sent successfully!' });
    } catch (error) {
        // Log the error for server-side debugging and return a 500 status code
        console.error('[AdminController] Broadcast Error:', error);
        res.status(500).json({ message: 'Failed to send broadcast' });
    }
};