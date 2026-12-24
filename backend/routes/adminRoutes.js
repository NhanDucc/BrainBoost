const router = require('express').Router();
const { auth, authorize } = require('../middleware/auth');
const adminController = require('../controllers/adminController');

// ==== Admin Dashboard Routes ====

// Fetch system-wide KPIs and recent activity log for the admin dashboard
router.get('/stats', auth, authorize('admin'), adminController.getDashboardStats);
// Transmit a system-wide real-time broadcast notification
router.post('/broadcast', auth, authorize('admin'), adminController.sendSystemBroadcast);

// Instructor application routes are mounted canonically via adminInstructorRoutes at /api/admin/instructors

// ==== User Management Routes ====

// Fetch a complete list of users (supports searching by name/email and filtering by role)
router.get('/users', auth, authorize('admin'), adminController.getAllUsers);
// Update a specific user's role (e.g., promote a student to instructor/admin)
router.patch('/users/:id/role', auth, authorize('admin'), adminController.updateUserRole);
// Permanently delete a user account from the system
router.delete('/users/:id', auth, authorize('admin'), adminController.deleteUser);

module.exports = router;