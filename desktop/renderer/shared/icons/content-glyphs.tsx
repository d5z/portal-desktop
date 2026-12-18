export const contentGlyphs = {
  // OpenAI mark from Lobe Icons (packages/static-svg/icons/openai.svg). See lobe-icons.LICENSE.
  openai: {
    viewBox: '0 0 24 24',
    content: (
      <path
        fill="currentColor"
        fillRule="evenodd"
        stroke="none"
        d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"
      />
    ),
  },
  'lucide-paperclip': {
    viewBox: '0 0 24 24',
    content: (
      <path d="m21.4 11.6-8.9 8.9a6 6 0 0 1-8.5-8.5l9.6-9.6a4 4 0 0 1 5.7 5.7l-9.6 9.6a2 2 0 0 1-2.8-2.8l8.9-8.9" />
    ),
  },
  'work-tag': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M3 5a2 2 0 0 1 2-2h6l10 10a2 2 0 0 1 0 2.8L15.8 21a2 2 0 0 1-2.8 0L3 11Z" />
        <circle cx="7.5" cy="7.5" r="1" fill="currentColor" stroke="none" />
      </>
    ),
  },
  'work-filter': { viewBox: '0 0 24 24', content: <path d="M4 6h16M7 12h10M10 18h4" /> },
  'work-display': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M4 6h6m4 0h6M4 12h10m4 0h2M4 18h3m4 0h9" />
        <circle cx="12" cy="6" r="2" />
        <circle cx="16" cy="12" r="2" />
        <circle cx="9" cy="18" r="2" />
      </>
    ),
  },
  // Inset Lucide paths with a fixed 1.5px stroke for the send control.
  'chat-send': {
    viewBox: '0 0 24 24',
    content: (
      <g transform="translate(0.1 3.26) scale(0.86)" strokeWidth="1.5">
        <path
          vectorEffect="non-scaling-stroke"
          d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"
        />
        <path vectorEffect="non-scaling-stroke" d="m21.854 2.147-10.94 10.939" />
      </g>
    ),
  },
  'chat-stop': {
    viewBox: '0 0 24 24',
    content: <rect width="12" height="12" x="6" y="6" rx="1.5" fill="currentColor" stroke="none" />,
  },
  'chat-arrow-up': {
    viewBox: '0 0 20 20',
    content: <path d="M10 16.667V3.333m-5.833 5.834L10 3.333l5.833 5.834" strokeWidth="1.33" />,
  },
  'chat-composer-stop': {
    viewBox: '0 0 20 20',
    content: (
      <rect width="11" height="11" x="4.5" y="4.5" rx="1.25" fill="currentColor" stroke="none" />
    ),
  },
  'chat-queue': {
    viewBox: '0 0 20 20',
    content: (
      <path
        d="M3.33 3.33V11q0 4 4 4h9.33m-2.08-2.08L16.66 15l-2.08 2.08M7.5 5h6.67M7.5 9.58h4.17"
        strokeWidth="1.33"
      />
    ),
  },
  'chat-audio': {
    viewBox: '0 0 24 24',
    content: <path d="M2 10v3M6 6v11M10 3v18M14 8v7M18 5v13M22 10v3" />,
  },
  'chat-play': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path
          d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"
          fill="currentColor"
          stroke="none"
        />
      </>
    ),
  },
  'chat-info': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <circle cx="12" cy="12" r="10" />
        <path d="M12 16v-4M12 8h.01" />
      </>
    ),
  },
  'chat-history': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M20 11.5a8 8 0 0 1-8 8H4l1.7-3.4A8 8 0 1 1 20 11.5Z" />
        <path d="M8 9h8M8 13h5" />
      </>
    ),
  },
  'chat-outline': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M21 11.5a9 9 0 0 1-9 8.5 10 10 0 0 1-4-.8L3 21l1.7-4.5A8 8 0 0 1 3 11.5a9 9 0 0 1 18 0Z" />
      </>
    ),
  },
  folder: {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M3 6h7l2 3h9v11H3z" />
      </>
    ),
  },
  'file-text-tall': {
    viewBox: '0 0 24 28',
    content: (
      <>
        <rect x="4" y="2" width="16" height="24" rx="4" stroke="currentColor" strokeWidth="1.6" />
        <path
          d="M8 9h8M8 14h6M8 19h4"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </>
    ),
  },
  'image-rounded': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
        <circle cx="9" cy="9" r="1.5" />
        <path d="m4 17 5-5 4 4 3-3 4 4" />
      </>
    ),
  },
  sparkles: {
    viewBox: '0 0 32 32',
    content: (
      <>
        <path
          d="M16 5c1.6 7 4 9.4 11 11-7 1.6-9.4 4-11 11C14.4 20 12 17.6 5 16c7-1.6 9.4-4 11-11Z"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <path d="M26 3v6M23 6h6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      </>
    ),
  },
  'chat-loading': {
    viewBox: '0 0 32 32',
    content: (
      <>
        <path d="M8 8.5h16a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H13l-6 4v-4a3 3 0 0 1-3-3v-10a3 3 0 0 1 3-3Z" />
        <path d="M10 15h12M10 19h7" />
      </>
    ),
  },
  monitor: {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M4 4h16v12H4zM8 20h8m-4-4v4" />
      </>
    ),
  },
  'folder-flat': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M3 6h7l2 2h9v12H3z" />
      </>
    ),
  },
  terminal: {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="m5 8 4 4-4 4m8 0h6" />
      </>
    ),
  },
  plugin: {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M8 3h8v5h5v8h-5v5H8v-5H3V8h5z" />
      </>
    ),
  },
  skill: {
    viewBox: '0 0 24 24',
    content: <path d="m12 3 8 4.5v9L12 21 4 16.5v-9L12 3Zm0 9 8-4.5M12 12v9M4 7.5 12 12" />,
  },
  directory: {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M3 7V5h7l2 3h9v12H3V7Z" />
      </>
    ),
  },
  'list-view': {
    viewBox: '0 0 24 24',
    content: <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />,
  },
  'download-wide': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4" />
      </>
    ),
  },
  'refresh-library': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M20 10a8 8 0 1 0-2 8M20 4v6h-6" />
      </>
    ),
  },
  file: {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M14 3H5v18h14V8l-5-5Zm0 0v6h5M8 13h8m-8 4h5" />
      </>
    ),
  },
  'file-web': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <rect x="3" y="4.5" width="18" height="15" rx="2" />
        <path d="M3 9h18M7 6.75h.01M10 6.75h.01M7 13h9m-9 3h5" />
      </>
    ),
  },
  'file-slides': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M14 3H5v18h14V8l-5-5Zm0 0v6h5" />
        <rect x="8" y="12" width="8" height="5" rx=".5" />
        <path d="M12 17v2m-2 0h4" />
      </>
    ),
  },
  'file-sheet': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M14 3H5v18h14V8l-5-5Zm0 0v6h5" />
        <path d="M8 12h8v6H8zM8 15h8m-4-3v6" />
      </>
    ),
  },
  'composer-file': {
    viewBox: '0 0 24 24',
    content: <path d="m8 13 7-7a3 3 0 0 1 4 4l-9 9a5 5 0 0 1-7-7l10-10M6 15l9-9" />,
  },
  'composer-ui': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <path d="M3 10h18M10 10v10" />
      </>
    ),
  },
  'composer-image': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <circle cx="8" cy="8" r="1.5" />
        <path d="m3 17 5-5 4 4 4-6 5 7" />
      </>
    ),
  },
  'composer-doc': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z" />
        <path d="M14 3v6h6M8 13h8M8 17h5" />
      </>
    ),
  },
  'composer-subagent': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <rect x="8" y="3" width="8" height="6" rx="2" />
        <path d="M12 9v4M6 16v-3h12v3" />
        <rect x="3" y="16" width="6" height="5" rx="1.5" />
        <rect x="15" y="16" width="6" height="5" rx="1.5" />
      </>
    ),
  },
  'composer-example': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="m9 5-6 7 6 7m6-14 6 7-6 7" />
        <path d="m13 5-2 14" />
      </>
    ),
  },
  'composer-computer': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <rect x="3" y="3" width="18" height="13" rx="2" />
        <path d="M12 16v5M8 21h8" />
      </>
    ),
  },
  'permission-read': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <rect x="5" y="3" width="14" height="18" rx="3" />
        <path d="M9 8h6M9 12h6M9 16h3" />
      </>
    ),
  },
  'permission-unlock': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <rect x="5" y="10" width="14" height="11" rx="3" />
        <path d="M9 10V7a4 4 0 0 1 7-2M12 14v3" />
      </>
    ),
  },
  'permission-shield': {
    viewBox: '0 0 24 24',
    content: (
      <>
        <path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z" />
        <path d="m8.5 12 2.5 2.5 4.5-5" />
      </>
    ),
  },
  'activity-check': { viewBox: '0 0 16 16', content: <path d="m3.5 8 3 3 6-6" /> },
  'activity-think': {
    viewBox: '0 0 16 16',
    content: <path d="M6 11h4M6.5 13h3M5.5 9.5a4.5 4.5 0 1 1 5 0L10 11H6Z" />,
  },
  'activity-tool': { viewBox: '0 0 16 16', content: <path d="m3.5 5 3 3-3 3M9 11h3.5" /> },
  'activity-error': {
    viewBox: '0 0 16 16',
    content: (
      <>
        <circle cx="8" cy="8" r="5.5" />
        <path d="M8 4.5v4M8 11h.01" />
      </>
    ),
  },
  'activity-stop': { viewBox: '0 0 16 16', content: <path d="M4 8h8" /> },
  'activity-wait': {
    viewBox: '0 0 16 16',
    content: (
      <>
        <circle cx="8" cy="8" r="5.5" />
        <path d="M8 4.5V8l2 1.5" />
      </>
    ),
  },
  'activity-chevron': { viewBox: '0 0 16 16', content: <path d="m6 4 4 4-4 4" /> },
  person: {
    viewBox: '0 0 24 24',
    content: (
      <>
        <circle cx="12" cy="8" r="3.5" />
        <path d="M5 21v-2a7 7 0 0 1 14 0v2" />
      </>
    ),
  },
  'lucide-zap': { viewBox: '0 0 24 24', content: <path d="m13 2-9 12h7l-1 8 10-12h-7z" /> },
} as const;
