/**
 * ContentCover Component
 * Generates a dynamic, CSS-based cover image for courses or tests.
 * Automatically applies a pastel color gradient based on the subject 
 * and formats the title to include the grade level.
 */
export default function ContentCover({ title, subject, grade, coverUrl, className, style }) {
    
    // If a valid cover URL exists, render the actual image
    if (coverUrl && coverUrl.trim() !== "") {
        return <img src={coverUrl} alt={title} className={className} style={{ objectFit: 'cover', ...style }} />;
    }

    // If no image is provided, render the dynamic CSS placeholder
    
    /**
     * Determines the background gradient based on the specific subject.
     * Uses a predefined pastel color palette for visual consistency.
     */
    const getBackground = (sub) => {
        const s = (sub || "").toLowerCase();
        if (s.includes("math")) return "var(--subj-math-bg)";
        if (s.includes("physic")) return "var(--subj-physics-bg)";
        if (s.includes("chemist")) return "var(--subj-chemistry-bg)";
        if (s.includes("english")) return "var(--subj-english-bg)";
        return "var(--bg-raised)";
    };

    /**
     * Formats the display name.
     * Appends the grade to the title only if it exists and isn't already part of the title.
     * Example: title="Calculus", grade="12" => "Calculus 12"
     */
    const safeTitle = title || "Untitled";
    const displayTitle = (grade && !safeTitle.includes(grade.toString())) 
        ? `${safeTitle} ${grade}` 
        : safeTitle;

    return (
        <div 
            className={className} 
            style={{
                background: getBackground(subject),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '16px',
                textAlign: 'center',
                width: '100%',
                height: '100%',
                borderRadius: '8px',
                minHeight: '130px',
                boxSizing: 'border-box',
                overflow: 'hidden',
                position: 'relative',
                ...style
            }}
        >
            {/* Subtle dotted pattern overlay to add visual texture to the flat gradient */}
            <div style={{
                position: 'absolute', inset: 0, opacity: 0.1,
                backgroundImage: 'none',
                backgroundSize: '20px 20px',
                borderRadius: '8px',
            }}></div>

            {/* Typography for the Title */}
            <h3 style={{
                margin: 0,
                color: 'var(--text-primary)',
                fontSize: 'clamp(16px, 2vw, 19px)',
                fontWeight: 600,
                lineHeight: 1.3,
                textWrap: 'balance',
                display: '-webkit-box',
                WebkitLineClamp: 3,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
                position: 'relative',
                zIndex: 1
            }}>
                {displayTitle}
            </h3>
        </div>
    );
}