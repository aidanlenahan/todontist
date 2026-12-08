/** Hand-drawn stroke icons (24×24 grid, currentColor). */
import type { SVGProps } from 'react';

const paths = {
  inbox: 'M4 13l2.5-7.5h11L20 13M4 13v5.5h16V13M4 13h4.5l1 2h5l1-2H20',
  today: 'M5 6h14v13H5zM5 10h14M9 4v4M15 4v4M12 13.5v3',
  upcoming: 'M5 6h14v13H5zM5 10h14M9 4v4M15 4v4M8.5 14h2M13.5 14h2M8.5 17h2',
  filter: 'M4 6h16M7 12h10M10 18h4',
  label: 'M4 12.5V5h7.5l8 8-7.5 7.5zM8 8.5h.01',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20',
  plus: 'M12 5v14M5 12h14',
  menu: 'M4 7h16M4 12h16M4 17h16',
  sidebar: 'M4 5h16v14H4zM9.5 5v14',
  bell: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5h4',
  settings:
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l1.8-1.4-1.8-3.2-2.2.6-1.6-1-.6-2.3h-3.6l-.6 2.3-1.6 1-2.2-.6L3.2 10.6 5 12l-1.8 1.4 1.8 3.2 2.2-.6 1.6 1 .6 2.3h3.6l.6-2.3 1.6-1 2.2.6 1.8-3.2z',
  chevronDown: 'M7 10l5 5 5-5',
  chevronRight: 'M10 7l5 5-5 5',
  chevronLeft: 'M14 7l-5 5 5 5',
  dots: 'M6 12h.01M12 12h.01M18 12h.01',
  close: 'M6 6l12 12M18 6L6 18',
  keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10',
  calendar: 'M5 6h14v13H5zM5 10h14M9 4v4M15 4v4',
  flag: 'M6 20V5M6 5h10l-2 4 2 4H6',
  repeat: 'M17 4l3 3-3 3M20 7H8a4 4 0 0 0-4 4M7 20l-3-3 3-3M4 17h12a4 4 0 0 0 4-4',
  comment: 'M5 5h14v10H10l-4 4v-4H5z',
  edit: 'M5 19l1-4L16 5l3 3L9 18zM14 7l3 3',
  trash: 'M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  move: 'M4 12h16M15 7l5 5-5 5',
  clock: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 8v4l3 2',
  alarm: 'M12 20a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM12 10v3.5l2 1.5M4 6l3-2.5M20 6l-3-2.5',
  deadline: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 4v8l5 5',
  hourglass: 'M7 4h10M7 20h10M8 4c0 5 8 5 8 8s-8 3-8 8M16 4c0 5-8 5-8 8',
  subtasks: 'M6 5v10a2 2 0 0 0 2 2h4M6 9h6M15 9h4M15 17h4',
  hash: 'M9 4L7 20M17 4l-2 16M4 9h16M4 15h16',
  star: 'M12 4l2.4 5 5.6.6-4.2 3.8 1.2 5.6L12 16.3 7 19l1.2-5.6L4 9.6 9.6 9z',
  archive: 'M4 5h16v4H4zM5 9v10h14V9M10 13h4',
  done: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM8.5 12.5l2.5 2.5 4.5-5',
  activity: 'M4 12h4l2-6 4 12 2-6h4',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4',
  moon: 'M19 14.5A7.5 7.5 0 0 1 9.5 5 7.5 7.5 0 1 0 19 14.5z',
  sync: 'M19 8a8 8 0 0 0-14 1M5 16a8 8 0 0 0 14-1M19 4v4h-4M5 20v-4h4',
  offline: 'M4 4l16 16M8.5 16.5a5 5 0 0 1 7 0M5.5 13a9 9 0 0 1 4-2.4M14.5 10.6a9 9 0 0 1 4 2.4M12 20h.01',
  warn: 'M12 4l9 16H3zM12 10v4M12 17h.01',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  section: 'M4 6h16M4 12h10M4 18h16',
  attach: 'M16 8l-6.5 6.5a2 2 0 0 0 2.8 2.8L19 10.6a4 4 0 0 0-5.7-5.7L6.6 11.6a6 6 0 0 0 8.5 8.5L20 15',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  indent: 'M4 6h16M10 12h10M4 18h16M4 10l3 2-3 2',
  outdent: 'M4 6h16M10 12h10M4 18h16M7 10l-3 2 3 2',
  priority: 'M6 20V5M6 5h10l-2 4 2 4H6',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20a7.5 7.5 0 0 1 15 0',
  description: 'M5 6h14M5 10h14M5 14h9M5 18h6',
  project: 'M9 4L7 20M17 4l-2 16M4 9h16M4 15h16',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  board: 'M4 5h4.5v14H4zM9.75 5h4.5v9h-4.5zM15.5 5H20v11h-4.5z',
  table: 'M4 5h16v14H4zM4 10h16M4 14.5h16M10 10v9',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  print: 'M7 9V4h10v5M7 17H5v-7h14v7h-2M7 14h10v6H7z',
  external: 'M14 5h5v5M19 5l-8 8M17 14v5H5V7h5',
} as const;

export type IconName = keyof typeof paths;

export function Icon({
  name,
  size = 18,
  title,
  ...rest
}: { name: IconName; size?: number; title?: string } & Omit<SVGProps<SVGSVGElement>, 'name'>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      className="icon"
      {...rest}
    >
      {title && <title>{title}</title>}
      <path d={paths[name]} />
    </svg>
  );
}
