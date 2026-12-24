import { useState, useEffect } from "react";
import SiteHeader from "./Header"
import SiteFooter from "./Footer"
import defaultAvatar from "../images/defaultAvatar.png";
import { useNavigate } from "react-router-dom";
import { api } from "../api.js";
import ContentCover from "../components/ContentCover";
import "../css/HomePage.css";

/**
 * HomePage Component
 * Serves as the landing page of the BrainBoost platform.
 * Features an AI-powered Learning Path generator, dynamic featured courses fetched from the backend, 
 * platform benefits, and student testimonials.
 */
const HomePage = () => {
  const navigate = useNavigate();

  // ==== State Management ====

  // ---- AI Learning Path States ----
  const [goal, setGoal] = useState("");
  const [pathResult, setPathResult] = useState(null);
  const [loadingPath, setLoadingPath] = useState(false);
  const [isSavingPath, setIsSavingPath] = useState(false);
  const [pathSaved, setPathSaved] = useState(false);

  // ---- Featured Courses States ----
  // Initializes an object grouping courses by subject to easily render categorized rows
  const [featuredCourses, setFeaturedCourses] = useState({
    math: [], english: [], physics: [], chemistry: []
  });
  const [loadingCourses, setLoadingCourses] = useState(true);

  // ==== Data Fetching ====

  /**
   * Fetches public courses from the backend on component mount.
   * Groups the fetched courses by subject and limits each category to the 3 most recent courses.
   */
  useEffect(() => {
    const fetchFeaturedCourses = async () => {
      try {
        setLoadingCourses(true);
        
        // Fetch all published courses from the public API endpoint
        const res = await api.get('/courses/public');
        const allCourses = Array.isArray(res.data) ? res.data : [];

        // Temporary object to group courses by subject, capped at 3 courses per subject
        const grouped = { math: [], english: [], physics: [], chemistry: [] };
        
        allCourses.forEach(course => {
          const subj = (course.subject || "").toLowerCase();
          // If the subject matches one of our keys and the array has less than 3 items, add it
          if (grouped[subj] && grouped[subj].length < 3) {
            grouped[subj].push(course);
          }
        });

        // Update state with the newly grouped data
        setFeaturedCourses(grouped);
      } catch (err) {
        console.error("Failed to fetch featured courses:", err);
      } finally {
        setLoadingCourses(false);
      }
    };

    fetchFeaturedCourses();
  }, []);

  // ==== UI Helper Components ====

  /**
   * Reusable UI Component for displaying a summarized course card on the homepage.
   */
  const CourseCard = ({ id, img, title, subject, grade, lessons, hours, price, onClick }) => (
  <article className="fc-card" onClick={onClick} role="button" tabIndex={0}>
    <div className="fc-thumb">
      <ContentCover coverUrl={img} title={title} subject={subject} grade={grade} />
    </div>

      <div className="fc-info">
        <h4 className="fc-title">{title}</h4>

        <div className="fc-meta">
          <span className="fc-meta-item">
            <i className="fc-ic fc-ic-lessons" /> {lessons || 0} lessons
          </span>
          <span className="fc-dot">•</span>
          <span className="fc-meta-item">
            <i className="fc-ic fc-ic-hours" /> {hours || 0} hours
          </span>
        </div>

        <div className="fc-price">
          {!price || price === 0 ? "Free" : `$${price}`}
        </div>
      </div>
    </article>
  );

  /**
   * Renders placeholder skeleton cards while courses are being fetched.
   * Prevents layout shift and provides visual feedback that data is loading.
   */
  const renderSkeletons = () => (
    <div className="fc-grid">
      {[1, 2, 3].map((i) => (
        <article key={i} className="fc-card" style={{ pointerEvents: 'none' }}>
          <div className="fc-thumb skeleton-box" style={{ height: '180px', borderRadius: '10px 10px 0 0' }}></div>
          <div className="fc-info">
            <div className="skeleton-box" style={{ height: '24px', width: '80%', marginBottom: '15px' }}></div>
            <div className="skeleton-box" style={{ height: '16px', width: '60%', marginBottom: '20px' }}></div>
            <div className="skeleton-box" style={{ height: '40px', width: '100%', borderRadius: '8px' }}></div>
          </div>
        </article>
      ))}
    </div>
  );

  /**
   * Helper function to render a complete Subject Section (e.g., Mathematics row).
   * Hides the entire section if no courses exist for that subject after loading completes.
   * * @param {String} subjectKey - The internal key for the subject (e.g., 'math')
   * @param {String} subjectTitle - The display name for the subject (e.g., 'Mathematics')
   */
  const renderSubjectSection = (subjectKey, subjectTitle) => {
    const courses = featuredCourses[subjectKey];
    
    // Completely hide the section if loading is done and there are no courses
    if (!loadingCourses && (!courses || courses.length === 0)) return null;

    return (
      <div key={subjectKey} style={{ marginBottom: '2rem' }}>
        <div className="fc-subject">
          <h3>{subjectTitle}</h3>
          {/* Navigate to the All Courses page with the specific subject pre-selected */}
          <button className="fc-more" onClick={() => navigate(`/courses?subject=${subjectKey}`)}>
            More <i className="bi bi-caret-right-fill"></i>
          </button>
        </div>
        
        {loadingCourses ? renderSkeletons() : (
          <div className="fc-grid">
            {courses.map(c => (
              <CourseCard
                key={c.id}
                id={c.id}
                img={c.coverUrl}
                title={c.title}
                subject={c.subject}
                grade={c.grade}
                lessons={c.lessons}
                hours={c.hours}
                price={c.priceUSD}
                onClick={() => navigate(`/courses/${c.id}`)}
            />
            ))}
          </div>
        )}
      </div>
    );
  };

  // ==== Event Handlers ====

  /**
   * Sends the user's goal to the AI backend to generate a personalized learning path.
   */
  const handleGeneratePath = async () => {
      if (!goal.trim()) return; // Prevent empty requests
      setLoadingPath(true);
      setPathSaved(false);  // Reset save state on new generation
      try {
          const res = await api.post('/courses/learning-path', { goal });
          setPathResult(res.data);
      } catch (err) {
          setPathResult({ advice: "Could not generate a learning path right now. Please try again.", path: [] });
      } finally {
          setLoadingPath(false);
      }
  };

  /**
   * Saves the generated learning path to the user's database profile.
   * Requires the user to be authenticated.
   */
  const handleSavePath = async () => {
      if (!pathResult) return;
      setIsSavingPath(true);
      try {
          await api.post('/learning/paths', {
              goal: goal,
              advice: pathResult.advice,
              path: pathResult.path
          });
          setPathSaved(true);
      } catch (error) {
          if (error.response && error.response.status === 401) {
              navigate('/login');
          } else {
              console.error("Failed to save learning path:", error);
          }
      } finally {
          setIsSavingPath(false);
      }
  };

  // ==== Main Render ====

  return (
    <div className="homepage">
      {/* ==== Header ==== */}
      <SiteHeader />

      {/* ====  Hero Section ==== */}
      <main id="main-content">
      <section className="hero">
        <h1>Structured lessons and practice for Math, Physics, Chemistry, and English</h1>
        <p>
          Read curated course materials, take timed exams with rubric feedback, and ask contextual questions inside every lesson.
        </p>
      </section>

      {/* --- AI Learning Path Section --- */}
      <section className="lp-section">
          <h2 className="lp-title">Not sure where to start?</h2>
          <p className="lp-sub">Describe your goal (for example, "Master Grade 10 Math") to get an ordered course sequence.</p>
          
          <div className="lp-input-box">
              <label htmlFor="learning-goal-input" className="sr-only">Learning goal</label>
              <textarea
                  id="learning-goal-input"
                  rows="3"
                  placeholder="Describe what you want to learn or prepare for"
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
              />
              <button
                  type="button"
                  className="lp-btn"
                  onClick={handleGeneratePath}
                  disabled={loadingPath}
              >
                  {loadingPath ? "Generating path..." : "Get learning path"}
              </button>
          </div>

          {/* Render the AI-generated learning path if data exists */}
          {pathResult && (
            <div className="lp-result">
              <div className="lp-advice">
                <i className="bi bi-chat-quote" aria-hidden="true" style={{marginRight:'10px'}}></i>
                {pathResult.advice}
              </div>

              <div className="path-list">
                {pathResult.path.map((item, index) => (
                  <div key={item.id} className="path-item">
                    <div className="path-step mono">{String(index + 1).padStart(2, '0')}</div>
                      <div className="path-content">
                        <h4>{item.title}</h4>
                        <p className="path-reason"><i className="bi bi-lightbulb" aria-hidden="true"></i> Reason: {item.reason}</p>
                        <div className="path-meta" style={{fontSize:'13px', color:'var(--text-muted)', marginBottom:'8px'}}>
                          {item.subject} · Grade {item.grade}
                        </div>
                        <button
                          type="button"
                          className="path-go-btn"
                          onClick={() => navigate(`/courses/${item.id}`)}
                        >
                          Open course <i className="bi bi-arrow-right" aria-hidden="true"></i>
                        </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Save Path Button */}
              <div style={{ textAlign: 'center', marginTop: '24px' }}>
                <button
                  type="button"
                  className="view-course-button"
                  style={{ background: pathSaved ? 'var(--success)' : '', color: pathSaved ? 'var(--on-success)' : '', boxShadow: 'none' }}
                  onClick={handleSavePath}
                  disabled={isSavingPath || pathSaved}
                >
                  {isSavingPath ? "Saving..." : pathSaved ? "Saved to Learning" : "Save learning path"}
                </button>
              </div>
            </div>
          )}
      </section>

      {/* ==== Dynamic Featured Courses Section ==== */}
      <section className="featured">
        <h2 className="section-title">Featured courses</h2>
        <p className="section-sub">
          Choose a subject to browse published courses.
        </p>

        {/* Dynamic rendering of course categories based on API data */}
        {renderSubjectSection("math", "Mathematics")}
        {renderSubjectSection("english", "English")}
        {renderSubjectSection("physics", "Physics")}
        {renderSubjectSection("chemistry", "Chemistry")}
        
        {/* If completely empty across all subjects, show a fallback message */}
        {!loadingCourses && Object.values(featuredCourses).every(arr => arr.length === 0) && (
            <p style={{textAlign: 'center', color: 'var(--text-secondary)'}}>More courses coming soon.</p>
        )}
      </section>

      {/* ==== Skills Gained Section ==== */}
      <section className="skills-section">
        <div className="skills-container">
          <div className="skills-image">
            <img src="/image/skill-gain.png" alt="Illustration of skills gained through structured study" />
          </div>
          <div className="skills-content">
            <h2>Skills students build with BrainBoost</h2>
            <p>
              Structured lessons, timed practice, and contextual Q&A help students build steady study habits across core subjects.
            </p>
            <ul className="skill-list">
              <li><i className="bi bi-check2 check-icon" aria-hidden="true"></i> Build a solid foundation in Math, English, Physics, and Chemistry.</li>
              <li><i className="bi bi-check2 check-icon" aria-hidden="true"></i> Strengthen problem-solving through graded practice and real scenarios.</li>
              <li><i className="bi bi-check2 check-icon" aria-hidden="true"></i> Develop analytical thinking with clear explanations and mistake logs.</li>
              <li><i className="bi bi-check2 check-icon" aria-hidden="true"></i> Keep consistent study habits with personalized course sequences.</li>
            </ul>
            <button type="button" className="view-course-button" onClick={() => navigate('/courses')} >Browse courses</button>
          </div>
        </div>
      </section>

      {/* ==== About Section ==== */}
      <section className="about-section">
        <div className="about-container">
          <div className="about-image">
            <img src="/image/about-bb.png" alt="About BrainBoost Visual" />
          </div>
          <div className="about-content">
            <h2>About BrainBoost</h2>
            <p>
              BrainBoost is an online learning platform designed to provide students from primary to high school with a modern and effective study experience. We focus on core subjects such as Mathematics, English, Physics, and Chemistry, combined with an AI Tutor that helps answer questions and create personalized learning paths for each student.
            </p>
            <p>
              BrainBoost is committed to innovating teaching methods, continuously updating content, listening to feedback from students and parents, and improving every detail to deliver the highest quality courses – helping students not only understand lessons faster but also foster a genuine passion for learning and develop critical thinking skills throughout their educational journey from elementary to high school.
            </p>
          </div>
        </div>
      </section>

      {/* ==== Why Study Section ==== */}
      <section className="why-section">
        <h2 className="why-title">Why should you study with BrainBoost</h2>

        <div className="why-container">
          <div className="why-image-left">
            <img src="/image/why-study-bb.png" alt="Why study with BrainBoost" />
          </div>

          <div className="why-right">
            <article className="why-card">
              <div className="why-thumb">
                <img src="/image/high-quality.png" alt="" />
              </div>
              <div className="why-card-body">
                <h3>High Quality</h3>
                <p>
                  All course content is carefully designed with both depth and quality in mind. Lessons are created by experienced teachers and enhanced with an AI Tutor to provide instant support, ensuring every learner gets the best guidance.
                </p>
              </div>
            </article>

            <article className="why-card">
              <div className="why-thumb">
                <img src="/image/essential-skills.png" alt="" />
              </div>
              <div className="why-card-body">
                <h3>Essential Skills</h3>
                <p>
                  BrainBoost courses help students build problem-solving abilities, logical thinking, and analytical skills across subjects like Math, English, Physics, and Chemistry — skills that benefit learning in school and life beyond the classroom.
                </p>
              </div>
            </article>

            <article className="why-card">
              <div className="why-thumb">
                <img src="/image/preparation-future.png" alt="" />
              </div>
              <div className="why-card-body">
                <h3>Strong Preparation for the Future</h3>
                <p>
                  From elementary to high school, BrainBoost builds a solid foundation for exams and future study. Each course develops steady habits and confidence across every grade.
                </p>
              </div>
            </article>
          </div>
        </div>
      </section>


      {/* ==== Testimonials Section ==== */}
      <section className="testimonials-section" id="testimonials">
        <h2 className="t-title">Student testimonials</h2>

        <div className="t-grid">
          <article className="t-card">
            <div className="t-header">
              <div className="t-avatar"><img src={defaultAvatar} alt="Nguyen Minh Anh" /></div>
              <div className="t-meta"><h3>Nguyen Minh Anh</h3><p className="t-sub">Grade 11 · Hanoi</p></div>
            </div>
            <p className="t-text">
              BrainBoost makes studying Math and Physics much easier. The lesson tutor explains each step clearly, and the practice sets help me prepare before class.
            </p>
            <div className="t-stars" aria-label="Rated 5 out of 5">
              <i className="bi bi-star-fill" aria-hidden="true"></i>
              <i className="bi bi-star-fill" aria-hidden="true"></i>
              <i className="bi bi-star-fill" aria-hidden="true"></i>
              <i className="bi bi-star-fill" aria-hidden="true"></i>
              <i className="bi bi-star-fill" aria-hidden="true"></i>
            </div>
          </article>

          <article className="t-card">
            <div className="t-header">
              <div className="t-avatar"><img src={defaultAvatar} alt="Le Thanh Binh" /></div>
              <div className="t-meta"><h3>Le Thanh Binh</h3><p className="t-sub">Grade 12 · Da Nang</p></div>
            </div>
            <p className="t-text">
              English used to be my weakest subject. Reviewing reading passages with contextual explanations helped me improve both comprehension and essays.
            </p>
            <div className="t-stars" aria-label="Rated 5 out of 5">
              <i className="bi bi-star-fill" aria-hidden="true"></i>
              <i className="bi bi-star-fill" aria-hidden="true"></i>
              <i className="bi bi-star-fill" aria-hidden="true"></i>
              <i className="bi bi-star-fill" aria-hidden="true"></i>
              <i className="bi bi-star-fill" aria-hidden="true"></i>
            </div>
          </article>

          <article className="t-card">
            <div className="t-header">
              <div className="t-avatar"><img src={defaultAvatar} alt="Tran Quynh Chi" /></div>
              <div className="t-meta"><h3>Tran Quynh Chi</h3><p className="t-sub">Grade 7 · Ho Chi Minh City</p></div>
            </div>
            <p className="t-text">
              Chemistry concepts are explained in small steps, so I can finally connect formulas to the reactions we study in class.
            </p>
            <div className="t-stars" aria-label="Rated 5 out of 5">
              <i className="bi bi-star-fill" aria-hidden="true"></i>
              <i className="bi bi-star-fill" aria-hidden="true"></i>
              <i className="bi bi-star-fill" aria-hidden="true"></i>
              <i className="bi bi-star-fill" aria-hidden="true"></i>
              <i className="bi bi-star-fill" aria-hidden="true"></i>
            </div>
          </article>
        </div>
      </section>
      </main>

      {/* ==== Footer ==== */}
      <SiteFooter />
    </div>
  );
};

export default HomePage;