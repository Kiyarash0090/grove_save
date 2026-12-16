import React, { useEffect, useRef } from 'react';
import { animate, stagger } from 'animejs';
import type { JSAnimation } from 'animejs';

interface AnimeAudioSpectrumProps {
  isPlaying: boolean;
  isBuffering?: boolean;
  bars?: number;
  className?: string;
  barClassName?: string;
}

export const AnimeAudioSpectrum: React.FC<AnimeAudioSpectrumProps> = ({
  isPlaying,
  isBuffering = false,
  bars = 14,
  className = 'h-6 flex items-end justify-center gap-[3px]',
  barClassName = 'w-[3px] h-full rounded-full bg-rose-500 dark:bg-rose-400',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const animRef = useRef<JSAnimation | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const barEls = Array.from(container.querySelectorAll<HTMLElement>('[data-spectrum-bar]'));
    if (barEls.length === 0) return;

    animRef.current?.revert();
    animRef.current = null;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (!isPlaying || isBuffering || prefersReduced) {
      animRef.current = animate(barEls, {
        scaleY: (_el: unknown, idx = 0) => (isBuffering ? 0.35 : 0.16 + ((idx % 3) * 0.08)),
        opacity: isBuffering ? 0.65 : 0.45,
        duration: 240,
        ease: 'outCubic',
      });
      return () => {
        animRef.current?.revert();
        animRef.current = null;
      };
    }

    animRef.current = animate(barEls, {
      scaleY: (_el: unknown, idx = 0) => {
        const waveA = 0.3 + ((idx * 37) % 7) * 0.1;
        const waveB = 0.88 - ((idx * 19) % 4) * 0.12;
        return [waveA, waveB];
      },
      opacity: [0.72, 1],
      duration: (_el: unknown, idx = 0) => 360 + (idx % 5) * 65,
      delay: stagger(38, { from: 'center' }),
      alternate: true,
      loop: true,
      ease: 'inOutSine',
    });

    return () => {
      animRef.current?.revert();
      animRef.current = null;
    };
  }, [isPlaying, isBuffering, bars]);

  return (
    <div ref={containerRef} aria-hidden="true" className={className}>
      {Array.from({ length: bars }).map((_, idx) => (
        <span
          key={idx}
          data-spectrum-bar
          style={{ transformOrigin: 'bottom', transform: 'scaleY(0.2)' }}
          className={barClassName}
        />
      ))}
    </div>
  );
};

interface AnimeProgressNumberProps {
  value: number;
  className?: string;
}

export const AnimeProgressNumber: React.FC<AnimeProgressNumberProps> = ({
  value,
  className = 'font-mono tabular-nums',
}) => {
  const spanRef = useRef<HTMLSpanElement | null>(null);
  const currentRef = useRef<{ val: number }>({ val: value });

  useEffect(() => {
    const el = spanRef.current;
    if (!el) return;

    const clamped = Math.max(0, Math.min(100, Math.round(value)));
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced) {
      currentRef.current.val = clamped;
      el.textContent = `${clamped}%`;
      return;
    }

    const anim = animate(currentRef.current, {
      val: clamped,
      duration: 240,
      ease: 'outCubic',
      onUpdate: () => {
        if (spanRef.current) {
          spanRef.current.textContent = `${Math.round(currentRef.current.val)}%`;
        }
      },
    });

    return () => {
      anim.revert();
    };
  }, [value]);

  return (
    <span ref={spanRef} className={className}>
      {Math.max(0, Math.min(100, Math.round(value)))}%
    </span>
  );
};

interface AnimeProgressRingProps {
  progress: number;
  size?: number;
  strokeWidth?: number;
  className?: string;
  children?: React.ReactNode;
}

export const AnimeProgressRing: React.FC<AnimeProgressRingProps> = ({
  progress,
  size = 38,
  strokeWidth = 3,
  className = '',
  children,
}) => {
  const circleRef = useRef<SVGCircleElement | null>(null);
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  useEffect(() => {
    const circle = circleRef.current;
    if (!circle) return;

    const clamped = Math.max(0, Math.min(100, progress));
    const targetOffset = circumference - (clamped / 100) * circumference;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced) {
      circle.style.strokeDashoffset = `${targetOffset}`;
      return;
    }

    const anim = animate(circle, {
      strokeDashoffset: targetOffset,
      duration: 260,
      ease: 'outCubic',
    });

    return () => {
      anim.revert();
    };
  }, [progress, circumference]);

  return (
    <div
      className={`relative inline-flex items-center justify-center shrink-0 ${className}`}
      style={{ width: size, height: size }}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="-rotate-90"
        aria-hidden="true"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          className="opacity-20"
        />
        <circle
          ref={circleRef}
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference}
        />
      </svg>
      {children && (
        <div className="absolute inset-0 flex items-center justify-center">
          {children}
        </div>
      )}
    </div>
  );
};

interface AnimeStaggerStripProps {
  triggerKey?: string | number;
  selector?: string;
  className?: string;
  children: React.ReactNode;
}

export const AnimeStaggerStrip: React.FC<AnimeStaggerStripProps> = ({
  triggerKey,
  selector = '[data-anime-item]',
  className = '',
  children,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    const items = Array.from(container.querySelectorAll<HTMLElement>(selector));
    if (items.length === 0) return;

    const anim = animate(items, {
      translateY: [8, 0],
      opacity: [0.35, 1],
      scale: [0.92, 1],
      duration: 380,
      delay: stagger(42),
      ease: 'outExpo',
    });

    return () => {
      anim.revert();
    };
  }, [triggerKey, selector]);

  return (
    <div ref={containerRef} className={className}>
      {children}
    </div>
  );
};
