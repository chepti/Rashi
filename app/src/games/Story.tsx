import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { StoryActivity, ActivityResult, LetterEvents } from '../data/types';
import { addLetterEvent } from '../lib/mastery';
import { uniqueLetters, LETTERS } from '../data/letters';
import { ProgressDots } from './ui';
import { playCorrect, playWrong } from '../lib/sound';
import { MoveHorizontal, MoveVertical } from '../ui/icons';

// סיפור עם קו מפריד נגרר. הלומד בוחר את כיוון הקו:
//  • "מצד לצד" (אופקי): מימין לקו — כתב רגיל, משמאלו — כתב רש"י.
//  • "מלמעלה למטה" (אנכי): מעל הקו — כתב רגיל, מתחתיו — כתב רש"י.
// בשני הכיוונים העזרה מתחילה בקצה שבו מתחילים לקרוא, והגרירה מוסיפה עוד עזרה.
//
// חשוב: הגרירה היא על הידית בלבד. קודם כל הקופסה תפסה את המגע (touchAction:'none')
// ואז אי אפשר היה לגלול את העמוד באצבע מעל הסיפור — והלומד נתקע בלי להגיע לכפתור.

const HARD = new Set(LETTERS.filter((l) => l.hard).map((l) => l.ch));
const LS_SPLIT = 'rashi_story_split';

type Split = 'h' | 'v';

function readSplit(): Split {
  try {
    return localStorage.getItem(LS_SPLIT) === 'v' ? 'v' : 'h';
  } catch {
    return 'h';
  }
}

/** ברירת מחדל: רוב הטקסט בכתב רש"י, רק הצצה קטנה בכתב רגיל בתחילת הקריאה */
const defaultPos = (s: Split) => (s === 'h' ? 0.82 : 0.18);
const clamp = (v: number) => Math.max(0.03, Math.min(0.97, v));

interface RowBox { top: number; h: number }

export default function Story({
  activity,
  onFinish,
}: {
  activity: StoryActivity;
  onFinish: (r: ActivityResult) => void;
}) {
  const [split, setSplit] = useState<Split>(readSplit);
  const [pos, setPos] = useState(() => defaultPos(readSplit()));
  const [phase, setPhase] = useState<'read' | 'quiz'>('read');
  const [qIdx, setQIdx] = useState(0);
  const [chosen, setChosen] = useState<number | null>(null);
  const [score, setScore] = useState(0);
  const [events] = useState<LetterEvents>({});

  const boxRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const dragging = useRef(false);
  const [rows, setRows] = useState<RowBox[]>([]);
  const [boxH, setBoxH] = useState(1);

  const horizontal = split === 'h';

  // מדידת מיקום כל פסקה בתוך הקופסה — דרוש כדי שקו אנכי יחצה את הסיפור כולו
  // ולא כל פסקה בנפרד (לכל פסקה יש חיתוך משלה, כי שני הכתבים נערמים באותה משבצת).
  const measure = useCallback(() => {
    const box = boxRef.current;
    if (!box) return;
    const b = box.getBoundingClientRect();
    setBoxH(b.height || 1);
    setRows(
      rowRefs.current.slice(0, activity.paragraphs.length).map((el) => {
        if (!el) return { top: 0, h: 1 };
        const r = el.getBoundingClientRect();
        return { top: r.top - b.top, h: r.height || 1 };
      })
    );
  }, [activity.paragraphs.length]);

  useLayoutEffect(() => {
    if (phase !== 'read') return;
    measure();
    const ro = new ResizeObserver(measure);
    if (boxRef.current) ro.observe(boxRef.current);
    window.addEventListener('resize', measure);
    // טעינת הפונטים משנה גבהים — למדוד שוב אחריה
    document.fonts?.ready?.then(measure).catch(() => {});
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [measure, split, phase]);

  const changeSplit = (s: Split) => {
    setSplit(s);
    setPos(defaultPos(s));
    try {
      localStorage.setItem(LS_SPLIT, s);
    } catch {
      /* גלישה פרטית — ההעדפה פשוט לא תישמר */
    }
  };

  const updateFromPoint = (clientX: number, clientY: number) => {
    const box = boxRef.current;
    if (!box) return;
    const r = box.getBoundingClientRect();
    setPos(clamp(horizontal ? (clientX - r.left) / r.width : (clientY - r.top) / r.height));
  };

  const onHandleKey = (e: React.KeyboardEvent) => {
    const step = 0.05;
    let d = 0;
    if (horizontal) {
      if (e.key === 'ArrowLeft') d = -step;
      if (e.key === 'ArrowRight') d = step;
    } else {
      if (e.key === 'ArrowUp') d = -step;
      if (e.key === 'ArrowDown') d = step;
    }
    if (d !== 0) {
      e.preventDefault();
      setPos((p) => clamp(p + d));
    }
  };

  const storyHardLetters = uniqueLetters(activity.paragraphs.join(' ')).filter((l) => HARD.has(l));

  /** איזה חלק מהפסקה מוצג בכתב רגיל, לפי כיוון הקו ומיקומו */
  const clipFor = (i: number): string => {
    if (horizontal) return `inset(0 0 0 ${pos * 100}%)`;
    const row = rows[i];
    if (!row) return 'inset(0 0 100% 0)'; // לפני המדידה — כתב רש"י בלבד
    const y = pos * boxH;
    const pct = ((y - row.top) / row.h) * 100; // היכן הקו חוצה את הפסקה הזו
    return `inset(0 0 ${Math.max(0, Math.min(100, 100 - pct))}% 0)`;
  };

  // כל פסקה מרונדרת פעמיים באותה משבצת (grid stacking) — כך הפסקאות
  // מיושרות זו מול זו והחשיפה של הכתב הרגיל נעשית בחיתוך לכל פסקה בנפרד.
  const LINE_H = 2.1;
  const paragraphRow = (text: string, i: number) => (
    <div
      key={i}
      ref={(el) => {
        rowRefs.current[i] = el;
      }}
      style={{ display: 'grid', marginBottom: 14 }}
    >
      <p
        className="rashi-font"
        style={{ gridArea: '1 / 1', margin: 0, padding: '0 28px', fontSize: 25, lineHeight: LINE_H }}
      >
        {text}
      </p>
      <p
        style={{
          gridArea: '1 / 1',
          margin: 0,
          padding: '0 28px',
          fontSize: 20,
          fontWeight: 500,
          lineHeight: (25 * LINE_H) / 20, // אותו גובה שורה בפיקסלים כמו שכבת הרש"י
          background: '#fff',
          clipPath: clipFor(i),
        }}
      >
        {text}
      </p>
    </div>
  );

  if (phase === 'quiz') {
    const q = activity.questions[qIdx];
    const choose = (i: number) => {
      if (chosen !== null) return;
      const ok = i === q.correct;
      setChosen(i);
      if (ok) playCorrect();
      else playWrong();
      if (ok) {
        setScore((s) => s + 1);
        // קריאה מוצלחת = חיזוק לאותיות הקשות שמופיעות בסיפור
        storyHardLetters.forEach((l) => addLetterEvent(events, l, true));
      }
      setTimeout(() => {
        setChosen(null);
        if (qIdx + 1 >= activity.questions.length) {
          onFinish({ score: score + (ok ? 1 : 0), max: activity.questions.length, letters: events });
        } else {
          setQIdx(qIdx + 1);
        }
      }, ok ? 800 : 1600);
    };
    return (
      <div style={{ textAlign: 'center' }}>
        <h3 style={{ marginBottom: 6 }}>שאלות על מה שקראתם</h3>
        <ProgressDots total={activity.questions.length} done={qIdx} />
        <p style={{ fontSize: 19, fontWeight: 700 }}>{q.prompt}</p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 460, margin: '0 auto' }}>
          {q.options.map((opt, i) => {
            let bg = '#fff';
            let border = '#e2e8f0';
            if (chosen !== null) {
              if (i === q.correct) { bg = 'var(--green-soft)'; border = 'var(--green)'; }
              else if (i === chosen) { bg = 'var(--red-soft)'; border = 'var(--red)'; }
            }
            return (
              <button
                key={i}
                onClick={() => choose(i)}
                className={chosen === i && i !== q.correct ? 'shake' : ''}
                style={{
                  background: bg,
                  border: `2px solid ${border}`,
                  borderRadius: 12,
                  padding: '12px 18px',
                  fontSize: 17,
                  fontWeight: 500,
                  transition: 'all 0.15s',
                }}
              >
                {opt}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  const splitOptions: Array<{ key: Split; label: string; hint: string }> = [
    { key: 'h', label: 'מצד לצד', hint: 'הקו עומד — גוררים ימינה ושמאלה' },
    { key: 'v', label: 'מלמעלה למטה', hint: 'הקו שוכב — גוררים למעלה ולמטה' },
  ];

  return (
    <div>
      {/* בחירת כיוון הקו — נשמרת למכשיר */}
      <div style={{ display: 'flex', gap: 8, justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <span style={{ fontSize: 13.5, color: 'var(--ink-soft)', fontWeight: 700 }}>כיוון הקו:</span>
        {splitOptions.map((o) => (
          <button
            key={o.key}
            type="button"
            className="pill"
            title={o.hint}
            aria-pressed={split === o.key}
            onClick={() => changeSplit(o.key)}
            style={{
              cursor: 'pointer',
              padding: '6px 14px',
              borderColor: split === o.key ? 'var(--teal)' : undefined,
              background: split === o.key ? 'var(--teal-soft)' : undefined,
              color: split === o.key ? 'var(--teal-dark)' : undefined,
              fontWeight: split === o.key ? 800 : 700,
            }}
          >
            {o.key === 'h' ? <MoveHorizontal size={15} /> : <MoveVertical size={15} />}
            {o.label}
          </button>
        ))}
      </div>

      <div
        ref={boxRef}
        style={{
          position: 'relative',
          background: 'linear-gradient(160deg,#fffdf5,#fdf6e3)',
          border: '2px solid #e7d9b0',
          borderRadius: 18,
          overflow: 'hidden',
          userSelect: 'none',
          boxShadow: 'var(--shadow)',
        }}
      >
        <div style={{ padding: '24px 0' }}>
          {activity.paragraphs.map((p, i) => paragraphRow(p, i))}
        </div>

        {/* הידית הנגררת — רק היא תופסת את המגע, כך שאפשר לגלול את העמוד על הטקסט */}
        <div
          onPointerDown={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            dragging.current = true;
          }}
          onPointerMove={(e) => {
            if (dragging.current) updateFromPoint(e.clientX, e.clientY);
          }}
          onPointerUp={() => { dragging.current = false; }}
          onPointerCancel={() => { dragging.current = false; }}
          onLostPointerCapture={() => { dragging.current = false; }}
          style={{
            position: 'absolute',
            zIndex: 3,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            touchAction: 'none',
            cursor: horizontal ? 'col-resize' : 'row-resize',
            ...(horizontal
              ? { top: 0, bottom: 0, left: `${pos * 100}%`, width: 40, marginLeft: -20 }
              : { left: 0, right: 0, top: `${pos * 100}%`, height: 40, marginTop: -20 }),
          }}
        >
          {/* הקו עצמו */}
          <div
            style={{
              position: 'absolute',
              background: 'var(--teal)',
              ...(horizontal
                ? { top: 0, bottom: 0, width: 4, left: '50%', marginLeft: -2 }
                : { left: 0, right: 0, height: 4, top: '50%', marginTop: -2 }),
            }}
          />
          <button
            type="button"
            role="slider"
            aria-label={horizontal ? 'הזזת הקו ימינה ושמאלה' : 'הזזת הקו למעלה ולמטה'}
            aria-valuemin={3}
            aria-valuemax={97}
            aria-valuenow={Math.round(pos * 100)}
            onKeyDown={onHandleKey}
            style={{
              position: 'relative',
              width: 44,
              height: 44,
              borderRadius: '50%',
              background: 'var(--teal)',
              color: '#fff',
              border: '3px solid #fff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 0,
              cursor: 'inherit',
              boxShadow: 'var(--shadow-lg)',
            }}
          >
            {horizontal ? <MoveHorizontal size={20} color="#fff" /> : <MoveVertical size={20} color="#fff" />}
          </button>
        </div>
      </div>

      <p style={{ textAlign: 'center', color: 'var(--ink-soft)', fontSize: 14 }}>
        {horizontal
          ? 'גררו את הידית: ימינה — יותר כתב רש"י, שמאלה — יותר כתב רגיל'
          : 'גררו את הידית: למעלה — יותר כתב רש"י, למטה — יותר כתב רגיל'}
      </p>
      <div style={{ textAlign: 'center' }}>
        <button className="btn" onClick={() => setPhase('quiz')}>
          קראתי! לשאלות ←
        </button>
      </div>
    </div>
  );
}
