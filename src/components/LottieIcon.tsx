import React, { useEffect, useRef } from 'react';
import lottie, { type AnimationItem } from 'lottie-web/build/player/lottie_light';
import type { LottieAnimationData } from '../utils/lottieAnimations';

interface LottieIconProps {
  animationData: LottieAnimationData;
  className?: string;
  loop?: boolean;
  autoplay?: boolean;
  speed?: number;
  tintCurrentColor?: boolean;
  ariaLabel?: string;
}

export const LottieIcon: React.FC<LottieIconProps> = ({
  animationData,
  className = 'w-5 h-5',
  loop = true,
  autoplay = true,
  speed = 1,
  tintCurrentColor = true,
  ariaLabel,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const animRef = useRef<AnimationItem | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Clone animation data so lottie-web never mutates shared module constants
    const clonedData = JSON.parse(JSON.stringify(animationData));

    const anim = lottie.loadAnimation({
      container,
      renderer: 'svg',
      loop: prefersReduced ? false : loop,
      autoplay: prefersReduced ? false : autoplay,
      animationData: clonedData,
      rendererSettings: {
        progressiveLoad: false,
        preserveAspectRatio: 'xMidYMid meet',
      },
    });

    anim.setSpeed(speed);
    animRef.current = anim;

    const syncColors = () => {
      if (prefersReduced) {
        const endFrame = Math.max(0, anim.totalFrames - 1);
        anim.goToAndStop(endFrame, true);
      }
    };

    const removeDomListener = anim.addEventListener('DOMLoaded', syncColors);

    // Run once synchronously if SVG mounted immediately
    syncColors();

    return () => {
      removeDomListener?.();
      anim.destroy();
      animRef.current = null;
    };
  }, [animationData, loop, autoplay, speed, tintCurrentColor]);

  return (
    <div
      ref={containerRef}
      role={ariaLabel ? 'img' : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      className={`inline-flex items-center justify-center shrink-0 pointer-events-none ${tintCurrentColor ? 'lottie-tint' : ''} ${className}`}
    />
  );
};
