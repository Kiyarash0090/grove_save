// Lightweight, self-contained Lottie (Bodymovin v5.7+) vector animation data
// designed for offline reliability and seamless currentColor theme inheritance.

export type LottieAnimationData = Record<string, unknown>;

const EASE_OUT = { i: { x: [0.16], y: [1] }, o: { x: [0.3], y: [0] } };
const EASE_IN_OUT = { i: { x: [0.42], y: [1] }, o: { x: [0.58], y: [0] } };
const EASE_OUT_2D = { i: { x: [0.16, 0.16], y: [1, 1] }, o: { x: [0.3, 0.3], y: [0, 0] } };
const EASE_OUT_3D = { i: { x: [0.16, 0.16, 0.16], y: [1, 1, 1] }, o: { x: [0.3, 0.3, 0.3], y: [0, 0, 0] } };
const EASE_IN_OUT_3D = { i: { x: [0.42, 0.42, 0.42], y: [1, 1, 1] }, o: { x: [0.58, 0.58, 0.58], y: [0, 0, 0] } };

/**
 * Animated download arrow gliding down into a tray with an expanding pulse ring.
 */
export const LOTTIE_DOWNLOAD_PULSE: LottieAnimationData = {
  v: '5.7.4',
  fr: 30,
  ip: 0,
  op: 45,
  w: 64,
  h: 64,
  nm: 'DownloadPulse',
  ddd: 0,
  assets: [],
  layers: [
    // Expanding ripple ring
    {
      ddd: 0,
      ind: 1,
      ty: 4,
      nm: 'Ring',
      sr: 1,
      ks: {
        o: {
          a: 1,
          k: [
            { t: 0, s: [0], ...EASE_OUT },
            { t: 10, s: [55], ...EASE_OUT },
            { t: 38, s: [0] },
          ],
        },
        r: { a: 0, k: 0 },
        p: { a: 0, k: [32, 32, 0] },
        a: { a: 0, k: [0, 0, 0] },
        s: {
          a: 1,
          k: [
            { t: 0, s: [65, 65, 100], ...EASE_OUT_3D },
            { t: 38, s: [118, 118, 100] },
          ],
        },
      },
      ao: 0,
      shapes: [
        {
          ty: 'gr',
          it: [
            { ty: 'el', p: { a: 0, k: [0, 0] }, s: { a: 0, k: [46, 46] }, d: 1, nm: 'Circle' },
            { ty: 'st', c: { a: 0, k: [0, 0, 0, 1] }, o: { a: 0, k: 100 }, w: { a: 0, k: 3 }, lc: 2, lj: 2, nm: 'Stroke' },
            { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
          ],
          nm: 'RingGroup',
        },
      ],
      ip: 0,
      op: 45,
      st: 0,
      bm: 0,
    },
    // Tray base
    {
      ddd: 0,
      ind: 2,
      ty: 4,
      nm: 'Tray',
      sr: 1,
      ks: {
        o: { a: 0, k: 100 },
        r: { a: 0, k: 0 },
        p: { a: 0, k: [32, 32, 0] },
        a: { a: 0, k: [0, 0, 0] },
        s: { a: 0, k: [100, 100, 100] },
      },
      ao: 0,
      shapes: [
        {
          ty: 'gr',
          it: [
            {
              ty: 'sh',
              ks: {
                a: 0,
                k: {
                  i: [[0, 0], [0, 0], [0, 0], [0, 0]],
                  o: [[0, 0], [0, 0], [0, 0], [0, 0]],
                  v: [[-15, 8], [-15, 15], [15, 15], [15, 8]],
                  c: false,
                },
              },
              nm: 'TrayPath',
            },
            { ty: 'st', c: { a: 0, k: [0, 0, 0, 1] }, o: { a: 0, k: 100 }, w: { a: 0, k: 4.5 }, lc: 2, lj: 2, nm: 'Stroke' },
            { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
          ],
          nm: 'TrayGroup',
        },
      ],
      ip: 0,
      op: 45,
      st: 0,
      bm: 0,
    },
    // Bouncing download arrow
    {
      ddd: 0,
      ind: 3,
      ty: 4,
      nm: 'Arrow',
      sr: 1,
      ks: {
        o: { a: 0, k: 100 },
        r: { a: 0, k: 0 },
        p: {
          a: 1,
          k: [
            { t: 0, s: [32, 27, 0], ...EASE_IN_OUT_3D },
            { t: 18, s: [32, 34, 0], ...EASE_IN_OUT_3D },
            { t: 36, s: [32, 27, 0], ...EASE_IN_OUT_3D },
            { t: 45, s: [32, 27, 0] },
          ],
        },
        a: { a: 0, k: [0, 0, 0] },
        s: { a: 0, k: [100, 100, 100] },
      },
      ao: 0,
      shapes: [
        {
          ty: 'gr',
          it: [
            {
              ty: 'sh',
              ks: {
                a: 0,
                k: {
                  i: [[0, 0], [0, 0]],
                  o: [[0, 0], [0, 0]],
                  v: [[0, -14], [0, 6]],
                  c: false,
                },
              },
              nm: 'Shaft',
            },
            {
              ty: 'sh',
              ks: {
                a: 0,
                k: {
                  i: [[0, 0], [0, 0], [0, 0]],
                  o: [[0, 0], [0, 0], [0, 0]],
                  v: [[-8.5, -2.5], [0, 6.5], [8.5, -2.5]],
                  c: false,
                },
              },
              nm: 'Head',
            },
            { ty: 'st', c: { a: 0, k: [0, 0, 0, 1] }, o: { a: 0, k: 100 }, w: { a: 0, k: 4.5 }, lc: 2, lj: 2, nm: 'Stroke' },
            { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
          ],
          nm: 'ArrowGroup',
        },
      ],
      ip: 0,
      op: 45,
      st: 0,
      bm: 0,
    },
  ],
};

/**
 * Smooth dual-arc orbital loader for metadata inspection & loading states.
 */
export const LOTTIE_ANALYZING_ORBIT: LottieAnimationData = {
  v: '5.7.4',
  fr: 30,
  ip: 0,
  op: 40,
  w: 64,
  h: 64,
  nm: 'AnalyzingOrbit',
  ddd: 0,
  assets: [],
  layers: [
    {
      ddd: 0,
      ind: 1,
      ty: 4,
      nm: 'OuterArc',
      sr: 1,
      ks: {
        o: { a: 0, k: 100 },
        r: {
          a: 1,
          k: [
            { t: 0, s: [0], i: { x: [1], y: [1] }, o: { x: [0], y: [0] } },
            { t: 40, s: [360] },
          ],
        },
        p: { a: 0, k: [32, 32, 0] },
        a: { a: 0, k: [0, 0, 0] },
        s: { a: 0, k: [100, 100, 100] },
      },
      ao: 0,
      shapes: [
        {
          ty: 'gr',
          it: [
            { ty: 'el', p: { a: 0, k: [0, 0] }, s: { a: 0, k: [42, 42] }, d: 1, nm: 'Arc' },
            { ty: 'st', c: { a: 0, k: [0, 0, 0, 1] }, o: { a: 0, k: 100 }, w: { a: 0, k: 4.5 }, lc: 2, lj: 2, nm: 'Stroke' },
            {
              ty: 'tm',
              s: { a: 0, k: 0 },
              e: {
                a: 1,
                k: [
                  { t: 0, s: [24], ...EASE_IN_OUT },
                  { t: 20, s: [72], ...EASE_IN_OUT },
                  { t: 40, s: [24] },
                ],
              },
              o: { a: 0, k: 0 },
              m: 1,
              nm: 'Trim',
            },
            { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
          ],
          nm: 'OuterGroup',
        },
      ],
      ip: 0,
      op: 40,
      st: 0,
      bm: 0,
    },
    {
      ddd: 0,
      ind: 2,
      ty: 4,
      nm: 'InnerDot',
      sr: 1,
      ks: {
        o: {
          a: 1,
          k: [
            { t: 0, s: [40], ...EASE_IN_OUT },
            { t: 20, s: [100], ...EASE_IN_OUT },
            { t: 40, s: [40] },
          ],
        },
        r: { a: 0, k: 0 },
        p: { a: 0, k: [32, 32, 0] },
        a: { a: 0, k: [0, 0, 0] },
        s: {
          a: 1,
          k: [
            { t: 0, s: [78, 78, 100], ...EASE_IN_OUT_3D },
            { t: 20, s: [108, 108, 100], ...EASE_IN_OUT_3D },
            { t: 40, s: [78, 78, 100] },
          ],
        },
      },
      ao: 0,
      shapes: [
        {
          ty: 'gr',
          it: [
            { ty: 'el', p: { a: 0, k: [0, 0] }, s: { a: 0, k: [12, 12] }, d: 1, nm: 'Dot' },
            { ty: 'fl', c: { a: 0, k: [0, 0, 0, 1] }, o: { a: 0, k: 100 }, r: 1, nm: 'Fill' },
            { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
          ],
          nm: 'DotGroup',
        },
      ],
      ip: 0,
      op: 40,
      st: 0,
      bm: 0,
    },
  ],
};

/**
 * Crisp circle draw + checkmark reveal for download completion / save confirmation.
 */
export const LOTTIE_SUCCESS_CHECK: LottieAnimationData = {
  v: '5.7.4',
  fr: 30,
  ip: 0,
  op: 36,
  w: 64,
  h: 64,
  nm: 'SuccessCheck',
  ddd: 0,
  assets: [],
  layers: [
    // Circle outline
    {
      ddd: 0,
      ind: 1,
      ty: 4,
      nm: 'Circle',
      sr: 1,
      ks: {
        o: { a: 0, k: 100 },
        r: { a: 0, k: 0 },
        p: { a: 0, k: [32, 32, 0] },
        a: { a: 0, k: [0, 0, 0] },
        s: {
          a: 1,
          k: [
            { t: 0, s: [82, 82, 100], ...EASE_OUT_3D },
            { t: 18, s: [104, 104, 100], ...EASE_OUT_3D },
            { t: 28, s: [100, 100, 100] },
          ],
        },
      },
      ao: 0,
      shapes: [
        {
          ty: 'gr',
          it: [
            { ty: 'el', p: { a: 0, k: [0, 0] }, s: { a: 0, k: [44, 44] }, d: 1, nm: 'Ring' },
            { ty: 'st', c: { a: 0, k: [0, 0, 0, 1] }, o: { a: 0, k: 100 }, w: { a: 0, k: 4.5 }, lc: 2, lj: 2, nm: 'Stroke' },
            {
              ty: 'tm',
              s: { a: 0, k: 0 },
              e: {
                a: 1,
                k: [
                  { t: 0, s: [0], ...EASE_OUT },
                  { t: 16, s: [100] },
                ],
              },
              o: { a: 0, k: -90 },
              m: 1,
              nm: 'Trim',
            },
            { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
          ],
          nm: 'CircleGroup',
        },
      ],
      ip: 0,
      op: 36,
      st: 0,
      bm: 0,
    },
    // Checkmark stroke
    {
      ddd: 0,
      ind: 2,
      ty: 4,
      nm: 'Check',
      sr: 1,
      ks: {
        o: { a: 0, k: 100 },
        r: { a: 0, k: 0 },
        p: { a: 0, k: [32, 32, 0] },
        a: { a: 0, k: [0, 0, 0] },
        s: { a: 0, k: [100, 100, 100] },
      },
      ao: 0,
      shapes: [
        {
          ty: 'gr',
          it: [
            {
              ty: 'sh',
              ks: {
                a: 0,
                k: {
                  i: [[0, 0], [0, 0], [0, 0]],
                  o: [[0, 0], [0, 0], [0, 0]],
                  v: [[-10.5, 0.5], [-3, 8], [11.5, -7.5]],
                  c: false,
                },
              },
              nm: 'CheckPath',
            },
            { ty: 'st', c: { a: 0, k: [0, 0, 0, 1] }, o: { a: 0, k: 100 }, w: { a: 0, k: 5 }, lc: 2, lj: 2, nm: 'Stroke' },
            {
              ty: 'tm',
              s: { a: 0, k: 0 },
              e: {
                a: 1,
                k: [
                  { t: 0, s: [0], ...EASE_OUT },
                  { t: 10, s: [0], ...EASE_OUT },
                  { t: 24, s: [100] },
                ],
              },
              o: { a: 0, k: 0 },
              m: 1,
              nm: 'Trim',
            },
            { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
          ],
          nm: 'CheckGroup',
        },
      ],
      ip: 0,
      op: 36,
      st: 0,
      bm: 0,
    },
  ],
};

/**
 * Calm floating media card & pulse wave for empty states (history, announcements, feeds).
 */
export const LOTTIE_EMPTY_MEDIA: LottieAnimationData = {
  v: '5.7.4',
  fr: 30,
  ip: 0,
  op: 90,
  w: 64,
  h: 64,
  nm: 'EmptyMedia',
  ddd: 0,
  assets: [],
  layers: [
    // Soft ambient halo
    {
      ddd: 0,
      ind: 1,
      ty: 4,
      nm: 'Halo',
      sr: 1,
      ks: {
        o: {
          a: 1,
          k: [
            { t: 0, s: [18], ...EASE_IN_OUT },
            { t: 45, s: [42], ...EASE_IN_OUT },
            { t: 90, s: [18] },
          ],
        },
        r: { a: 0, k: 0 },
        p: { a: 0, k: [32, 32, 0] },
        a: { a: 0, k: [0, 0, 0] },
        s: {
          a: 1,
          k: [
            { t: 0, s: [92, 92, 100], ...EASE_IN_OUT_3D },
            { t: 45, s: [108, 108, 100], ...EASE_IN_OUT_3D },
            { t: 90, s: [92, 92, 100] },
          ],
        },
      },
      ao: 0,
      shapes: [
        {
          ty: 'gr',
          it: [
            { ty: 'el', p: { a: 0, k: [0, 0] }, s: { a: 0, k: [48, 48] }, d: 1, nm: 'Circle' },
            { ty: 'st', c: { a: 0, k: [0, 0, 0, 1] }, o: { a: 0, k: 100 }, w: { a: 0, k: 2 }, lc: 2, lj: 2, nm: 'Stroke' },
            { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
          ],
          nm: 'HaloGroup',
        },
      ],
      ip: 0,
      op: 90,
      st: 0,
      bm: 0,
    },
    // Floating media frame + download arrow
    {
      ddd: 0,
      ind: 2,
      ty: 4,
      nm: 'MediaCard',
      sr: 1,
      ks: {
        o: { a: 0, k: 90 },
        r: { a: 0, k: 0 },
        p: {
          a: 1,
          k: [
            { t: 0, s: [32, 31, 0], ...EASE_IN_OUT_3D },
            { t: 45, s: [32, 34, 0], ...EASE_IN_OUT_3D },
            { t: 90, s: [32, 31, 0] },
          ],
        },
        a: { a: 0, k: [0, 0, 0] },
        s: { a: 0, k: [100, 100, 100] },
      },
      ao: 0,
      shapes: [
        {
          ty: 'gr',
          it: [
            { ty: 'rc', p: { a: 0, k: [0, 0] }, s: { a: 0, k: [32, 24] }, r: { a: 0, k: 5 }, d: 1, nm: 'Frame' },
            {
              ty: 'sh',
              ks: {
                a: 0,
                k: {
                  i: [[0, 0], [0, 0], [0, 0]],
                  o: [[0, 0], [0, 0], [0, 0]],
                  v: [[-4, -5], [6, 0], [-4, 5]],
                  c: true,
                },
              },
              nm: 'PlayTriangle',
            },
            { ty: 'st', c: { a: 0, k: [0, 0, 0, 1] }, o: { a: 0, k: 100 }, w: { a: 0, k: 2.8 }, lc: 2, lj: 2, nm: 'Stroke' },
            { ty: 'tr', p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 }, o: { a: 0, k: 100 } },
          ],
          nm: 'CardGroup',
        },
      ],
      ip: 0,
      op: 90,
      st: 0,
      bm: 0,
    },
  ],
};

// Keep unused reference guard clean
void EASE_OUT_2D;
