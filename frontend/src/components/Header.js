import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import defaultAvatar from "../images/defaultAvatar.png";
import { useUser } from "../context/UserContext";
import { toAbsolute, withBust } from "../utils/url";
import { useSocket } from "../context/SocketContext";
import "../css/Header.css";

// ==== Utility Functions ====

/**
 * Formats a given date string into a human-readable "time ago" format.
 * @param {String|Date} dateString - The date to format.
 * @returns {String} Formatted string (e.g., "Just now", "5m ago", "2h ago", "3d ago").
 */
const formatTimeAgo = (dateString) => {
  const date = new Date(dateString);
  const now = new Date();
  const seconds = Math.floor((now - date) / 1000);
  
  if (seconds < 60) return "Just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  
  // Fallback to standard date format if older than a week
  return date.toLocaleDateString();
};

// ==== Main Component ====

/**
 * SiteHeader Component
 * The global navigation bar that handles user routing, responsive mobile menus,
 * real-time notifications, and user authentication state (login/logout).
 */
const SiteHeader = () => {
  // ---- UI States ----
  const [showMenu, setShowMenu] = useState(false);
  const [showNotif, setShowNotif] = useState(false);
  const [showMobileNav, setShowMobileNav] = useState(false);
  const [showLogoutModal, setShowLogoutModal] = useState(false);

  // ---- Toast State ----
  const [toast, setToast] = useState({ show: false, title: "", msg: "", type: "system" });

  // ---- Data States ----
  const [notifications, setNotifications] = useState([]);
  
  // ---- Global Context & Routing ----
  const { user, theme, toggleTheme, fetchMe, signOut } = useUser();
  const socket = useSocket();
  const navigate = useNavigate();

  // ==== Lifecycle Effects ====

  // Fetch user profile data when the component mounts
  useEffect(() => {
    fetchMe();
  }, [fetchMe]);

  // Fetch initial notifications
  useEffect(() => {
    if (user) {
      fetchNotifications();
    }
  }, [user]);

  // ---- SOCKET.IO LISTENER (The Magic Happens Here) ----
  useEffect(() => {
    if (!socket) {
        console.log("No socket connection in Header!");
        return;
    }

    console.log("Header connected to Socket:", socket.id);

    const handleNewNotification = (newNotif) => {
      console.log("Received new notification:", newNotif);
      // Add the new notification to the TOP of the current list
      setNotifications(prev => [newNotif, ...prev]);

      // Trigger the Toast display at the corner of the screen
      setToast({
        show: true,
        title: newNotif.title,
        msg: newNotif.message,
        type: newNotif.type || "system"
      });
    };

    socket.on('new_notification', handleNewNotification);

    // Listen for the "Read" status sync event from other tabs
    const handleSyncRead = ({ notifId }) => {
        if (notifId === 'all') {
            setNotifications(prev => prev.map(n => ({ ...n, isRead: true })));
        } else {
            setNotifications(prev => prev.map(n => n._id === notifId ? { ...n, isRead: true } : n));
        }
    };
    
    socket.on('sync_read_status', handleSyncRead);

    // Cleanup listeners when the component unmounts
    return () => {
      socket.off('new_notification', handleNewNotification);
      socket.off('sync_read_status', handleSyncRead);
    };
  }, [socket]);

  // Automatically hide the Toast after 4 seconds
  useEffect(() => {
    if (toast.show) {
      const timer = setTimeout(() => setToast({ show: false, title: "", msg: "", type: "" }), 4000);
      return () => clearTimeout(timer);
    }
  }, [toast.show]);

  // Handle Escape key and clicks outside dropdown menus
  useEffect(() => {
    const closeMenus = (e) => {
      if (!e.target.closest(".user-menu")) setShowMenu(false);
      if (!e.target.closest(".notif-menu")) setShowNotif(false);
    };
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        setShowMenu(false);
        setShowNotif(false);
        setShowMobileNav(false);
        setShowLogoutModal(false);
      }
    };

    document.addEventListener("click", closeMenus);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("click", closeMenus);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  // ==== API & Event Handlers ====

  /**
   * Fetches the latest notifications for the logged-in user from the server.
   */
  const fetchNotifications = async () => {
    try {
      const res = await api.get('/notifications');
      setNotifications(res.data);
    } catch (err) {
      console.error("Failed to fetch notifications");
    }
  };

  /**
   * Toggles the user profile menu and ensures the notification menu is closed.
   */
  const handleToggleMenu = () => {
    setShowMenu(v => !v);
    setShowNotif(false);
  };

  /**
   * Toggles the notification menu and ensures the user profile menu is closed.
   */
  const handleToggleNotif = () => {
    setShowNotif(v => !v);
    setShowMenu(false);
  };

  /**
   * Initiates the logout process by hiding menus and showing the confirmation modal.
   */
  const handleLogoutClick = () => {
    setShowMenu(false); // Close the dropdown menu
    setShowLogoutModal(true); // Open the confirmation modal
  };

  /**
   * Executes the actual logout API call, clears local user context, and redirects.
   * Prevents "Zombie Sessions" by enforcing strict cleanup sequence.
   */
  const confirmLogout = async () => {
    try {
      // Request backend to destroy all authentication cookies
      await api.post("/auth/logout");
      
      // Clear frontend context ONLY if the backend request succeeds
      signOut();  
      setShowLogoutModal(false);

      // Manually destroy the CSRF cookie on the client side as a fallback
      document.cookie = "csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;";
      
      // Hard redirect to the login page to snap all data-fetching loops
      window.location.href = "/"; 
      
    } catch (error) {
      console.error("Logout Error:", error);
      setToast({
        show: true,
        title: "Sign out failed",
        msg: "Could not reach the server. Please try again.",
        type: "error"
      });
      setShowLogoutModal(false);
    }
  };

  /**
   * Handles navigation to the contact page.
   * Redirects unauthenticated users to the login page first, preserving their intended destination.
   */
  const goContact = (e) => {
    e.preventDefault();
    setShowMobileNav(false);

    if (user) {
      navigate('/contact');
    } else {
      navigate('/login', { state: { from: { pathname: '/contact' } } });
    }
  };

  /**
   * Marks all notifications as read in the database and updates the local state.
   */
  const handleMarkAllRead = async (e) => {
    e.stopPropagation(); // Prevent the dropdown from closing when clicking the button
    try {
      await api.put('/notifications/read');
      // Update local state to instantly remove the unread styling and badge
      setNotifications(prev => prev.map(n => ({ ...n, isRead: true })));
    } catch (err) {
      console.error("Failed to mark notifications as read");
    }
  };

  /**
   * Handles clicking on a specific notification.
   * Marks it as read if necessary, then navigates to the associated link.
   * @param {Object} notif - The notification object clicked.
   */
  const handleNotifClick = async (notif) => {
    setShowNotif(false); // Close the menu
    
    // If the notification is unread, call the API to mark it as read
    if (!notif.isRead) {
        try {
            await api.put(`/notifications/${notif._id}/read`);
            
            // Instantly update the local state to remove the blue background and dot
            setNotifications(prev => prev.map(n => 
                n._id === notif._id ? { ...n, isRead: true } : n
            ));
        } catch (err) {
            console.error("Failed to mark notification as read");
        }
    }

    // Redirect the user to the relevant page (e.g., test results)
    if (notif.link) navigate(notif.link);
  };

  // ==== Render Preparation & UI ====

  // Calculate the number of unread notifications for the bell badge
  const unreadCount = notifications.filter(n => !n.isRead).length;

  // Prepare avatar URL with cache-busting to ensure newly uploaded avatars reflect immediately
  const rawAvatar = user?.avatarUrl ? toAbsolute(user.avatarUrl) : defaultAvatar;
  const avatarSrc = user?.avatarUrl ? withBust(rawAvatar, user.updatedAt) : defaultAvatar;
  const displayName = user?.fullname || "Name";

  return (
    <>
      <a href="#main-content" className="skip-link">Skip to main content</a>
      <header className="header">

        {/* ==== Left Section: Mobile Menu Button & Logo ==== */}
        <div className="header-left">
          <button
            type="button"
            className="mobile-menu-btn"
            aria-label={showMobileNav ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={showMobileNav}
            aria-controls="primary-navigation"
            onClick={() => setShowMobileNav(!showMobileNav)}
          >
            <i className={`bi ${showMobileNav ? 'bi-x' : 'bi-list'}`} aria-hidden="true"></i>
          </button>
          <a className="logo" href="/">
            <span className="logo-mark" aria-hidden="true"></span>
            <span>BrainBoost</span>
          </a>
        </div>

        {/* ==== Center Section: Main Navigation (Responsive Drawer) ==== */}
        <nav id="primary-navigation" aria-label="Primary" className={`main-nav ${showMobileNav ? 'open' : ''}`}>
          {user?.role === 'admin' && <a href="/admin">Admin</a>}
          {(user?.role === 'instructor') && <a href="/instructor">Teaching</a>}
          <a href="/courses">Courses</a>
          <a href="/tests">Online Exam</a>
          <a href="/about">About Us</a>
          <a href="/contact" onClick={goContact}>Contact</a>
        </nav>

        {/* ==== Right Section: Theme Toggle, Notifications & User Avatar ==== */}
        <div className="header-right">
          <button
            type="button"
            className="theme-toggle-btn"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            title={theme === "dark" ? "Light mode" : "Dark mode"}
          >
            <i className={`bi ${theme === "dark" ? "bi-sun" : "bi-moon"}`} aria-hidden="true"></i>
          </button>
          {user ? (
            <>
              {/* --- Notification Bell --- */}
              <div className="notif-menu">
                <button
                  type="button"
                  className="notif-icon-btn"
                  aria-label={`Notifications${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`}
                  aria-expanded={showNotif}
                  aria-haspopup="true"
                  onClick={handleToggleNotif}
                >
                  <i className="bi bi-bell" aria-hidden="true"></i>
                  {unreadCount > 0 && <span className="notif-badge" aria-hidden="true">{unreadCount > 9 ? '9+' : unreadCount}</span>}
                </button>

                {showNotif && (
                  <div className="notif-dropdown" role="dialog" aria-label="Notifications">
                    <div className="notif-header">
                      <h4>Notifications</h4>
                      {unreadCount > 0 && (
                        <button type="button" className="mark-read-btn" onClick={handleMarkAllRead}>
                          Mark all read
                        </button>
                      )}
                    </div>

                    <div className="notif-body">
                      {notifications.length === 0 ? (
                        <div className="notif-empty">
                          <i className="bi bi-bell-slash" aria-hidden="true"></i>
                          <p>No notifications yet</p>
                        </div>
                      ) : (
                        notifications.map(notif => (
                          <button
                            type="button"
                            key={notif._id}
                            className={`notif-item ${!notif.isRead ? 'unread' : ''}`}
                            onClick={() => handleNotifClick(notif)}
                          >
                            <div className={`notif-icon-circle type-${notif.type}`} aria-hidden="true">
                              {notif.type === 'ai_grading' && <i className="bi bi-pencil-square"></i>}
                              {notif.type === 'leaderboard' && <i className="bi bi-trophy"></i>}
                              {notif.type === 'system' && <i className="bi bi-info-circle"></i>}
                              {notif.type === 'content' && <i className="bi bi-journal-check"></i>}
                              {!['ai_grading', 'leaderboard', 'system', 'content'].includes(notif.type) && <i className="bi bi-bell"></i>}
                            </div>
                            <div className="notif-content">
                              <div className="notif-title">{notif.title}</div>
                              <div className="notif-message">{notif.message}</div>
                              <div className="notif-time">{formatTimeAgo(notif.createdAt)}</div>
                            </div>
                            {!notif.isRead && <span className="notif-unread-dot" aria-label="Unread"></span>}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* --- User Profile Menu --- */}
              <div className="user-menu">
                <button
                  type="button"
                  className="avatar-btn"
                  aria-label="Open account menu"
                  aria-expanded={showMenu}
                  aria-haspopup="menu"
                  onClick={handleToggleMenu}
                >
                  <img
                    src={avatarSrc}
                    alt={`${displayName} avatar`}
                    className="avatar"
                  />
                </button>
                {showMenu && (
                  <div className="dropdown-menu" role="menu">
                    <div className="dropdown-profile-head">
                      <img src={avatarSrc} alt="" className="dropdown-avatar" aria-hidden="true" />
                      <div className="dropdown-name">{displayName}</div>
                    </div>

                    <button type="button" role="menuitem" className="menu-item" onClick={() => { setShowMenu(false); navigate("/profile"); }}>
                      <span className="menu-left">
                        <i className="bi bi-person menu-icon" aria-hidden="true"></i>
                        <span>My Profile</span>
                      </span>
                      <i className="bi bi-chevron-right arrow" aria-hidden="true"></i>
                    </button>

                    <button type="button" role="menuitem" className="menu-item" onClick={() => { setShowMenu(false); navigate("/learning"); }}>
                      <span className="menu-left">
                        <i className="bi bi-journals menu-icon" aria-hidden="true"></i>
                        <span>Learning</span>
                      </span>
                      <i className="bi bi-chevron-right arrow" aria-hidden="true"></i>
                    </button>

                    <button type="button" role="menuitem" className="menu-item" onClick={() => { setShowMenu(false); navigate("/settings"); }}>
                      <span className="menu-left">
                        <i className="bi bi-gear menu-icon" aria-hidden="true"></i>
                        <span>Settings</span>
                      </span>
                      <i className="bi bi-chevron-right arrow" aria-hidden="true"></i>
                    </button>

                    <button type="button" role="menuitem" className="menu-item" onClick={() => { setShowMenu(false); navigate("/help"); }}>
                      <span className="menu-left">
                        <i className="bi bi-question-circle menu-icon" aria-hidden="true"></i>
                        <span>Help</span>
                      </span>
                      <i className="bi bi-chevron-right arrow" aria-hidden="true"></i>
                    </button>

                    <button type="button" role="menuitem" className="menu-item menu-item--danger" onClick={handleLogoutClick}>
                      <span className="menu-left">
                        <i className="bi bi-box-arrow-right menu-icon" aria-hidden="true"></i>
                        <span>Logout</span>
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <a href="/login" className="account-link">Log in</a>
          )}
        </div>
      </header>

      {/* ==== Mobile Navigation Backdrop Overlay ==== */}
      {showMobileNav && (
        <button
          type="button"
          className="mobile-nav-backdrop"
          aria-label="Close navigation menu"
          onClick={() => setShowMobileNav(false)}
        />
      )}

      {/* ==== Logout Confirmation Modal ==== */}
      {showLogoutModal && (
        <div
          className="logout-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="logout-modal-title"
          onClick={() => setShowLogoutModal(false)}
        >
          <div className="logout-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="lm-icon" aria-hidden="true">
              <i className="bi bi-box-arrow-right"></i>
            </div>
            <h3 id="logout-modal-title" className="lm-title">Sign out</h3>
            <p className="lm-desc">
              Are you sure you want to sign out of BrainBoost?
            </p>
            <div className="lm-actions">
              <button type="button" className="lm-btn-cancel" onClick={() => setShowLogoutModal(false)}>Cancel</button>
              <button type="button" className="lm-btn-danger" onClick={confirmLogout}>Sign out</button>
            </div>
          </div>
        </div>
      )}

      {/* ==== CORNER TOAST NOTIFICATION ==== */}
      {toast.show && (
        <div className="bb-toast-region" role="status" aria-live="polite">
          <button
            type="button"
            className={`bb-toast bb-toast--${toast.type === 'error' ? 'error' : 'info'}`}
            onClick={() => setToast({ ...toast, show: false })}
            style={{ textAlign: 'left', cursor: 'pointer' }}
          >
            <i className={`bi ${toast.type === 'error' ? 'bi-exclamation-circle' : 'bi-bell'}`} aria-hidden="true"></i>
            <span>
              <strong style={{ display: 'block', fontWeight: 500 }}>{toast.title}</strong>
              <span style={{ fontSize: '13px', opacity: 0.9 }}>{toast.msg}</span>
            </span>
          </button>
        </div>
      )}
    </>
  );
};

export default SiteHeader;