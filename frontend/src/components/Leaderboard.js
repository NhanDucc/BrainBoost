import React, { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import SiteHeader from "./Header";
import SiteFooter from "./Footer";
import { api } from "../api";
import defaultAvatar from "../images/defaultAvatar.png";
import "../css/Leaderboard.css";

export default function Leaderboard() {
    const { id } = useParams(); // Test ID từ URL
    const navigate = useNavigate();
    
    const [testInfo, setTestInfo] = useState(null);
    const [leaderboard, setLeaderboard] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    useEffect(() => {
        const fetchLeaderboardData = async () => {
            try {
                // Lấy thông tin bài test (để hiển thị Title)
                const testRes = await api.get(`/tests/public/${id}`);
                setTestInfo(testRes.data);

                // Lấy dữ liệu bảng xếp hạng
                const lbRes = await api.get(`/tests/public/${id}/leaderboard`);
                setLeaderboard(lbRes.data);
            } catch (err) {
                setError("Failed to load leaderboard data.");
                console.error(err);
            } finally {
                setLoading(false);
            }
        };

        fetchLeaderboardData();
    }, [id]);

    return (
        <div className="leaderboard-page">
            <SiteHeader />
            
            <main id="main-content" className="lb-container">
                <div className="lb-header animate-fade">
                    <button type="button" className="ghost-btn" onClick={() => navigate(-1)} style={{ marginBottom: '20px' }}>
                        <i className="bi bi-arrow-left" aria-hidden="true"></i> Back
                    </button>
                    <h1><i className="bi bi-trophy" aria-hidden="true"></i> Leaderboard</h1>
                    {loading ? (
                        <p>Loading ranking data...</p>
                    ) : error ? (
                        <p style={{ color: 'var(--danger-ink)' }}>{error}</p>
                    ) : (
                        <p>Top performers for <strong>{testInfo?.title || "this test"}</strong></p>
                    )}
                </div>

                {!loading && !error && (
                    <div className="lb-card animate-fade" style={{ animationDelay: '0.1s' }}>
                        {leaderboard.length === 0 ? (
                            <div className="lb-empty">
                                <i className="bi bi-inbox" aria-hidden="true" style={{ fontSize: '36px', display: 'block', marginBottom: '10px' }}></i>
                                No attempts recorded for this test yet.
                            </div>
                        ) : (
                            <div style={{ overflowX: 'auto' }}>
                                <table className="lb-table">
                                    <thead>
                                        <tr>
                                            <th className="lb-rank">Rank</th>
                                            <th>Student</th>
                                            <th>Score</th>
                                            <th>Time spent</th>
                                            <th>Date</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {leaderboard.map((entry, idx) => {
                                            const isAnon = entry.isAnonymous;
                                            const displayName = isAnon ? "Anonymous student" : entry.user;
                                            const displayAvatar = isAnon ? defaultAvatar : (entry.avatar || defaultAvatar);
                                            const displayDate = new Date(entry.date).toLocaleDateString();

                                            return (
                                                <tr key={idx} className={idx < 3 ? `top-${idx+1}` : ''}>
                                                    <td className="lb-rank">
                                                        <span className="lb-rank-badge">{String(idx + 1).padStart(2, '0')}</span>
                                                    </td>
                                                    <td className="lb-user">
                                                        <img
                                                            src={displayAvatar}
                                                            alt=""
                                                            onError={(e) => { e.target.onerror = null; e.target.src = defaultAvatar; }}
                                                        />
                                                        <span>{displayName}</span>
                                                    </td>
                                                    <td className="lb-score">{entry.score} / {entry.maxScore}</td>
                                                    <td className="tabular-nums">{entry.timeSpent} mins</td>
                                                    <td className="mono" style={{ color: 'var(--text-muted)', fontSize: '13px' }}>{displayDate}</td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                )}
            </main>

            <SiteFooter />
        </div>
    );
}