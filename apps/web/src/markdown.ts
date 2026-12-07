/**
 * Markdown → sanitized HTML. Task names get inline markdown only (bold, italic, strike, code, links);
 * descriptions and comments get full GFM. Everything goes through DOMPurify; links open in a new tab.
 */
import DOMPurify from 'dompurify';
import { Marked } from 'marked';

const md = new Marked({ gfm: true, breaks: true });

let hooked = false;
function purify(html: string, inline: boolean): string {
  if (!hooked) {
    hooked = true;
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A') {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    });
  }
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: inline
      ? ['strong', 'em', 'del', 's', 'code', 'a', 'br']
      : [
          'p',
          'br',
          'strong',
          'em',
          'del',
          's',
          'code',
          'pre',
          'a',
          'ul',
          'ol',
          'li',
          'blockquote',
          'h1',
          'h2',
          'h3',
          'h4',
          'h5',
          'h6',
          'hr',
          'table',
          'thead',
          'tbody',
          'tr',
          'th',
          'td',
          'input',
          'img',
        ],
    ALLOWED_ATTR: ['href', 'title', 'type', 'checked', 'disabled', 'src', 'alt', 'align'],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|\/|#)/i,
  });
}

const inlineCache = new Map<string, string>();

/** Inline markdown for task names (bare URLs become links too). */
export function renderInline(text: string): string {
  const hit = inlineCache.get(text);
  if (hit !== undefined) return hit;
  const html = purify(md.parseInline(text, { async: false }) as string, true);
  if (inlineCache.size > 2000) inlineCache.clear();
  inlineCache.set(text, html);
  return html;
}

export function renderBlock(text: string): string {
  return purify(md.parse(text, { async: false }) as string, false);
}

/** Plain text of inline markdown (for titles, aria labels, copy as text). */
export function plainText(text: string): string {
  return text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|~~|\*|_|`)(.+?)\1/g, '$2');
}
