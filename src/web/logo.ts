/** The logo's tile: Ollama's own look is black on white and grey. */
export const TILE = '#E4E4E7';

/**
 * The logo as SVG. The penguin is the one of coolify-tui: per project only the tile's colour and what it wears and says change.
 * assets/logo.svg is written from here by `pnpm screenshots`.
 */
export const logo = (attributes: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" ${attributes}>
  <rect width="120" height="120" rx="26" fill="${TILE}"/>
  <g transform="translate(60 60) scale(.77) translate(-60 -49.5)">
    <path fill="#17191C" d="M22 46C19 28 20 8 24-4 28-14 41-13 44-3 47 6 48 16 48 26zM98 46c3-18 2-38-2-50-4-10-17-9-20 1-3 9-4 19-4 29z"/>
    <path fill="#FFF" d="M30 20C29 12 30 5 32 0 34-4 37-3 38 0 40 5 40 10 40 14zM90 20c1-8 0-15-2-20-2-4-5-3-6 0-2 5-2 10-2 14z"/>
    <path fill="#E8501A" d="M34 102h20v10H34zM66 102h20v10H66z"/>
    <path fill="#17191C" d="M20 104V50a40 40 0 0 1 80 0v54z"/>
    <g fill="#FFF"><circle cx="49" cy="17" r="8"/><circle cx="60" cy="12" r="10"/><circle cx="71" cy="17" r="8"/><circle cx="60" cy="22" r="9"/></g>
    <path fill="#FFF" d="M32 95V52a15 15 0 0 1 28-7 15 15 0 0 1 28 7v43z"/>
    <circle cx="46" cy="52" r="5" fill="#17191C"/>
    <circle cx="74" cy="52" r="5" fill="#17191C"/>
    <path fill="none" stroke="#E8501A" stroke-width="8" stroke-linecap="square" d="M50 65l11 9-11 9"/>
    <path fill="#17191C" d="M66 80h5v7h-5zM73 73h5v14h-5zM80 66h5v21h-5z"/>
  </g>
</svg>
`;
