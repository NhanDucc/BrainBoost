import { createContext, useContext, useEffect, useState, useCallback } from "react";
import { api } from "../api";

const THEME_STORAGE_KEY = "bb_theme";
const UserContext = createContext(null);
export const useUser = () => useContext(UserContext);

const getSystemTheme = () => {
    if (typeof window !== "undefined" && window.matchMedia) {
        return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    return "light";
};

const readStoredTheme = () => {
    try {
        const stored = localStorage.getItem(THEME_STORAGE_KEY);
        if (stored === "dark" || stored === "light") return stored;
    } catch {
        // Ignore storage restrictions
    }
    return null;
};

const applyTheme = (theme) => {
    const resolved = theme === "dark" || theme === "light" ? theme : getSystemTheme();
    document.documentElement.setAttribute("data-theme", resolved);
    try {
        localStorage.setItem(THEME_STORAGE_KEY, resolved);
    } catch {
        // Ignore storage restrictions
    }
    return resolved;
};

const safeReadCachedUser = () => {
    const raw = localStorage.getItem("bb_user");
    if (!raw || raw === "undefined" || raw === "null") return null;
    try {
        return JSON.parse(raw);
    } catch {
        localStorage.removeItem("bb_user");
        return null;
    }
};

export function UserProvider({ children }) {
    const [user, setUser] = useState(safeReadCachedUser);
    const [authResolved, setAuthResolved] = useState(false);
    const [theme, setThemeState] = useState(() => readStoredTheme() || getSystemTheme());

    // Keep DOM data-theme synced whenever state changes
    useEffect(() => {
        applyTheme(theme);
    }, [theme]);

    // Follow OS theme changes when the user hasn't picked a manual preference
    useEffect(() => {
        if (typeof window === "undefined" || !window.matchMedia) return;
        const mq = window.matchMedia("(prefers-color-scheme: dark)");
        const handleChange = (e) => {
            if (!readStoredTheme()) {
                setThemeState(e.matches ? "dark" : "light");
            }
        };
        mq.addEventListener?.("change", handleChange);
        return () => mq.removeEventListener?.("change", handleChange);
    }, []);

    const setTheme = useCallback((nextTheme) => {
        if (nextTheme !== "dark" && nextTheme !== "light") return;
        setThemeState(nextTheme);
        applyTheme(nextTheme);
    }, []);

    const toggleTheme = useCallback(async () => {
        const nextTheme = theme === "dark" ? "light" : "dark";
        setTheme(nextTheme);

        // Sync with backend preferences only when authenticated
        if (user) {
            try {
                const res = await api.put("/users/me/preferences", { theme: nextTheme });
                const updated = res.data?.user || res.data;
                if (updated) {
                    setUser(updated);
                    localStorage.setItem("bb_user", JSON.stringify(updated));
                }
            } catch {
                // Keep local theme choice even if network fails
            }
        }
    }, [theme, user, setTheme]);

    const setUserEverywhere = useCallback((u) => {
        if (!u) {
            setUser(null);
            localStorage.removeItem("bb_user");
            return;
        }
        setUser(u);
        localStorage.setItem("bb_user", JSON.stringify(u));

        // Only apply account preference if the user has no explicit local override yet
        const accountTheme = u.preferences?.theme;
        if (accountTheme === "dark" || accountTheme === "light") {
            setThemeState(accountTheme);
            applyTheme(accountTheme);
        }
    }, []);

    const signOut = () => {
        setUser(null);
        localStorage.removeItem("bb_user");
        // Intentionally keep the user's chosen light/dark theme after logout
    };

    const fetchMe = useCallback(async () => {
        try {
            const res = await api.get("/users/me");
            const u = res.data?.user || res.data || null;
            setUserEverywhere(u);
        } catch (err) {
            if (err.response && (err.response.status === 401 || err.response.status === 403)) {
                signOut();
            }
        } finally {
            setAuthResolved(true);
        }
    }, [setUserEverywhere]);

    useEffect(() => { fetchMe(); }, [fetchMe]);

    return (
        <UserContext.Provider value={{ user, authResolved, theme, setTheme, toggleTheme, setUser: setUserEverywhere, fetchMe, signOut }}>
            {children}
        </UserContext.Provider>
    );
}
