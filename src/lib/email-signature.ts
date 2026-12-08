export const MAX_EMAIL_SIGNATURE_LENGTH = 1000;
export const MAX_EMAIL_SIGNATURE_HTML_LENGTH = 16_000;
export const MAX_SIGNATURE_IMAGES = 5;
export const SIGNATURE_IMAGE_SRC_PREFIX = '/api/settings/signature/images/';

const SUPPORTED_IMAGE_TYPES = new Set([
	'image/png',
	'image/jpeg',
	'image/gif',
	'image/webp',
	'image/svg+xml',
	'image/avif'
]);

const SIGNATURE_IMAGE_ID_PATTERN = /^[a-z0-9-]+$/i;
const PAIRED_SIGNATURE_TAGS = new Set(['div', 'p', 'b', 'strong', 'i', 'em', 'u', 's', 'span', 'a']);
const BLOCK_SIGNATURE_TAGS = new Set(['div', 'p']);
const RICH_SIGNATURE_TAG = /<(?:img|b|strong|i|em|u|s|a)(?=[\s/>])/i;

/** Keep intentional line breaks while removing transport and trailing whitespace noise. */
export function normalizeEmailSignature(value: string): string {
	return value
		.replace(/\r\n?/g, '\n')
		.split('\n')
		.map((line) => line.trimEnd())
		.join('\n')
		.trim();
}

function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}

function decodeHtmlEntities(value: string): string {
	return value
		.replace(/&nbsp;/gi, ' ')
		.replace(/&amp;/gi, '&')
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>')
		.replace(/&quot;/gi, '"')
		.replace(/&#39;|&apos;/gi, "'")
		.replace(/&#(x)?([0-9a-f]+);/gi, (_match, hex: string | undefined, code: string) => {
			const parsed = Number.parseInt(code, hex ? 16 : 10);
			if (Number.isNaN(parsed) || parsed < 0 || parsed > 0x10ffff) return '';
			try {
				return String.fromCodePoint(parsed);
			} catch {
				return '';
			}
		});
}

export function isSupportedSignatureImageType(contentType: string): boolean {
	return SUPPORTED_IMAGE_TYPES.has(contentType.trim().toLowerCase().split(';', 1)[0]);
}

export function signatureImageSrc(imageId: string): string {
	return `${SIGNATURE_IMAGE_SRC_PREFIX}${encodeURIComponent(imageId)}`;
}

export function signatureImageContentId(imageId: string): string {
	return `sig-${imageId.trim().toLowerCase()}@quickinbox`;
}

function readTagAttribute(attributes: string, name: string): string | null {
	const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i');
	const match = pattern.exec(attributes);
	if (!match) return null;
	const raw = match[1] ?? match[2] ?? match[3] ?? '';
	return decodeHtmlEntities(raw).trim();
}

function sanitizeSignatureHref(raw: string | null): string | null {
	if (!raw) return null;
	const cleaned = raw.replace(/[\u0000-\u0020]+/g, '').trim();
	if (!cleaned) return null;
	if (/^(?:https?:|mailto:|tel:)/i.test(cleaned)) return raw.trim();
	return null;
}

function parseSignatureImageWidth(raw: string | null): number | null {
	if (!raw) return null;
	const parsed = Number.parseInt(raw, 10);
	if (!Number.isFinite(parsed) || parsed <= 0) return null;
	return Math.min(600, Math.max(24, parsed));
}

function buildSignatureImageStyle(width: number | null): string {
	return width !== null
		? `width:${width}px;max-width:100%;height:auto;vertical-align:middle;`
		: 'max-width:100%;height:auto;vertical-align:middle;';
}

/**
 * Strip unsafe markup and normalize signature HTML without requiring DOMParser
 * (Workers have no DOM). Only formatting tags, safe links, and uploaded
 * signature images (`data-sig-image`) survive.
 */
export function sanitizeSignatureHtml(
	rawHtml: string,
	options: { allowedImageIds?: ReadonlySet<string> } = {}
): string {
	const stripped = rawHtml
		.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
		.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
		.replace(/<!--[\s\S]*?-->/g, '');

	const tokens = stripped.split(/(<[^>]+>)/g);
	const stack: string[] = [];
	const parts: string[] = [];

	for (const token of tokens) {
		if (!token) continue;
		if (!token.startsWith('<') || !token.endsWith('>')) {
			// Preserve explicit non-breaking spaces in HTML while keeping normal text safe.
			const withNbspMarkers = token.replace(/&nbsp;/gi, '\u00a0');
			const decoded = decodeHtmlEntities(withNbspMarkers);
			parts.push(escapeHtml(decoded).replaceAll('\u00a0', '&nbsp;'));
			continue;
		}

		const closing = /^<\/\s*([a-z0-9-]+)\s*>$/i.exec(token);
		if (closing) {
			const tag = closing[1].toLowerCase();
			const openIndex = stack.lastIndexOf(tag);
			if (openIndex === -1) continue;
			while (stack.length > openIndex) {
				const popped = stack.pop()!;
				parts.push(`</${popped}>`);
			}
			continue;
		}

		const opening = /^<\s*([a-z0-9-]+)([\s\S]*?)\/?\s*>$/i.exec(token);
		if (!opening) continue;
		const tag = opening[1].toLowerCase();
		const attrs = opening[2] ?? '';

		if (tag === 'br') {
			parts.push('<br>');
			continue;
		}

		if (tag === 'img') {
			const id = readTagAttribute(attrs, 'data-sig-image');
			if (!id || !SIGNATURE_IMAGE_ID_PATTERN.test(id)) continue;
			if (options.allowedImageIds && !options.allowedImageIds.has(id)) continue;

			const alt = (readTagAttribute(attrs, 'alt') ?? '').slice(0, 200);
			const width = parseSignatureImageWidth(readTagAttribute(attrs, 'width'));
			const widthAttr = width !== null ? ` width="${width}"` : '';
			parts.push(
				`<img data-sig-image="${escapeHtml(id)}" src="${signatureImageSrc(id)}" alt="${escapeHtml(alt)}"${widthAttr} style="${buildSignatureImageStyle(width)}">`
			);
			continue;
		}

		if (!PAIRED_SIGNATURE_TAGS.has(tag)) continue;

		if (tag === 'a') {
			const href = sanitizeSignatureHref(readTagAttribute(attrs, 'href'));
			if (!href) continue;
			stack.push('a');
			parts.push(`<a href="${escapeHtml(href)}">`);
			continue;
		}

		stack.push(tag);
		parts.push(`<${tag}>`);
	}

	while (stack.length > 0) {
		parts.push(`</${stack.pop()!}>`);
	}

	let sanitized = parts.join('').trim();
	// Drop empty paired tags left behind after stripping disallowed elements, keeping <div><br></div> blank lines.
	for (;;) {
		const next = sanitized.replace(
			/<(div|p|b|strong|i|em|u|s|span|a)(?:\s[^>]*)?><\/\1>/gi,
			''
		);
		if (next === sanitized) break;
		sanitized = next;
	}
	if (!sanitized) return '';
	if (!signatureHtmlToPlainText(sanitized) && extractSignatureImageIds(sanitized).length === 0) {
		return '';
	}
	return sanitized;
}

/** Convert rich signature HTML into clean plain text, preserving intentional line breaks. */
export function signatureHtmlToPlainText(html: string): string {
	if (!html.trim()) return '';
	const tokens = html
		.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
		.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
		.split(/(<[^>]+>)/g);

	let out = '';
	for (const token of tokens) {
		if (!token) continue;
		if (!token.startsWith('<') || !token.endsWith('>')) {
			out += decodeHtmlEntities(token);
			continue;
		}
		const match = /^<\/?\s*([a-z0-9-]+)/i.exec(token);
		if (!match) continue;
		const tag = match[1].toLowerCase();
		if (tag === 'br') {
			out += '\n';
		} else if (BLOCK_SIGNATURE_TAGS.has(tag) && out.length > 0 && !out.endsWith('\n')) {
			out += '\n';
		}
	}

	return normalizeEmailSignature(out);
}

/** Convert a plain-text signature into initial HTML for the rich signature editor. */
export function plainTextToSignatureHtml(text: string): string {
	const normalized = normalizeEmailSignature(text);
	if (!normalized) return '';
	return normalized
		.split('\n')
		.map((line) => `<div>${line ? escapeHtml(line) : '<br>'}</div>`)
		.join('');
}

export function signatureHasRichFormatting(html: string): boolean {
	return RICH_SIGNATURE_TAG.test(html);
}

export function extractSignatureImageIds(html: string | null | undefined): string[] {
	if (!html) return [];
	const seen = new Set<string>();
	const ids: string[] = [];
	for (const match of html.matchAll(/<img\b[^>]*>/gi)) {
		const id = readTagAttribute(match[0].slice(4, -1), 'data-sig-image');
		if (id && SIGNATURE_IMAGE_ID_PATTERN.test(id) && !seen.has(id)) {
			seen.add(id);
			ids.push(id);
		}
	}
	return ids;
}

/** Rewrite stored `/api/settings/signature/images/<id>` references to `cid:` parts for outbound MIME. */
export function renderSignatureHtmlForEmail(
	html: string,
	cidByImageId: ReadonlyMap<string, string>
): string {
	return html.replace(/<img\b([^>]*)>/gi, (_whole, rawAttrs: string) => {
		const id = readTagAttribute(rawAttrs, 'data-sig-image');
		if (!id) return '';
		const cid = cidByImageId.get(id);
		if (!cid) return '';

		const alt = (readTagAttribute(rawAttrs, 'alt') ?? '').slice(0, 200);
		const width = parseSignatureImageWidth(readTagAttribute(rawAttrs, 'width'));
		const widthAttr = width !== null ? ` width="${width}"` : '';
		return `<img src="cid:${escapeHtml(cid)}" alt="${escapeHtml(alt)}"${widthAttr} style="${buildSignatureImageStyle(width)}">`;
	});
}

/** Mailbox sign-off wins when set; otherwise the account signature. */
export function pickEmailSignature(
	mailbox: string | null | undefined,
	account: string | null | undefined
): string {
	return normalizeEmailSignature(mailbox ?? '') || normalizeEmailSignature(account ?? '');
}

/** Resolve active signature (text + optional rich HTML); mailbox replaces account as a unit. */
export function resolveEmailSignature(
	mailbox: { text?: string | null; html?: string | null },
	account: { text?: string | null; html?: string | null }
): { text: string; html: string | null } {
	const mailboxText = normalizeEmailSignature(mailbox.text ?? '');
	const mailboxHtml = mailbox.html?.trim() || null;
	if (mailboxText || mailboxHtml) {
		return { text: mailboxText, html: mailboxHtml };
	}
	return {
		text: normalizeEmailSignature(account.text ?? ''),
		html: account.html?.trim() || null
	};
}

/** Empty input becomes null so the mailbox falls back to the account signature. */
export function parseMailboxSignature(value: string): string | null {
	const signature = normalizeEmailSignature(value);
	if (signature.length > MAX_EMAIL_SIGNATURE_LENGTH) {
		throw new Error(`Signature must be ${MAX_EMAIL_SIGNATURE_LENGTH} characters or fewer`);
	}
	return signature || null;
}

export function normalizeSignaturePayload(
	input: { signature?: string | null; signatureHtml?: string | null },
	options: { allowedImageIds?: ReadonlySet<string> } = {}
): { text: string; html: string | null } {
	let html: string | null = null;
	if (typeof input.signatureHtml === 'string' && input.signatureHtml.trim()) {
		if (input.signatureHtml.length > MAX_EMAIL_SIGNATURE_HTML_LENGTH) {
			throw new Error(`Signature HTML must be ${MAX_EMAIL_SIGNATURE_HTML_LENGTH} characters or fewer`);
		}
		const sanitized = sanitizeSignatureHtml(input.signatureHtml, options);
		if (extractSignatureImageIds(sanitized).length > MAX_SIGNATURE_IMAGES) {
			throw new Error(`Signature can include at most ${MAX_SIGNATURE_IMAGES} images`);
		}
		if (sanitized && signatureHasRichFormatting(sanitized)) {
			html = sanitized;
		} else if (sanitized) {
			const derived = signatureHtmlToPlainText(sanitized);
			if (derived.length > MAX_EMAIL_SIGNATURE_LENGTH) {
				throw new Error(`Signature must be ${MAX_EMAIL_SIGNATURE_LENGTH} characters or fewer`);
			}
			return { text: derived, html: null };
		}
	}

	const rawText =
		typeof input.signature === 'string'
			? input.signature
			: html
				? signatureHtmlToPlainText(html)
				: '';
	const text = normalizeEmailSignature(rawText);
	if (text.length > MAX_EMAIL_SIGNATURE_LENGTH) {
		throw new Error(`Signature must be ${MAX_EMAIL_SIGNATURE_LENGTH} characters or fewer`);
	}
	if (!text && !html) return { text: '', html: null };
	return { text, html };
}

/**
 * A message that is itself a whole document — it opens with <html> (after any
 * <?xml?>, doctype or comments) and closes with </body> or </html> — rather than a
 * fragment that quotes one (a forward appends the original after the note).
 */
function isCompleteDocument(html: string): boolean {
	let pos = 0;
	for (;;) {
		while (pos < html.length && /\s/.test(html[pos])) pos++;
		if (html.startsWith('<!--', pos)) {
			const end = html.indexOf('-->', pos + 4);
			if (end === -1) return false;
			pos = end + 3;
		} else if (/^<(?:\?xml|!doctype)/i.test(html.slice(pos, pos + 9))) {
			const end = html.indexOf('>', pos);
			if (end === -1) return false;
			pos = end + 1;
		} else {
			break;
		}
	}
	return /^<html[\s>]/i.test(html.slice(pos, pos + 6)) && /<\/(?:body|html)\s*>\s*$/i.test(html);
}

/** The document's own closing tags, anchored at the end so quoted or commented ones never match. */
const DOCUMENT_TAIL = /(?:<\/body\s*>\s*(?:<\/html\s*>\s*)?|<\/html\s*>\s*)$/i;

/** Keep the sign-off inside the document's own <body> so the markup stays well formed. */
function insertBeforeBodyClose(document: string, signatureHtml: string): string {
	const tail = DOCUMENT_TAIL.exec(document);
	if (!tail) return `${document}\n${signatureHtml}`;
	return `${document.slice(0, tail.index)}${signatureHtml}\n${document.slice(tail.index)}`;
}

/** Append the configured sign-off to both MIME alternatives exactly once at send time. */
export function appendEmailSignature(input: {
	text: string;
	html: string | null;
	signature: string;
	signatureHtml?: string | null;
}): { text: string; html: string | null } {
	const signature = normalizeEmailSignature(input.signature);
	const richHtml = input.signatureHtml?.trim() || null;
	if (!signature && !richHtml) return { text: input.text, html: input.html };

	const text = signature ? `${input.text.trimEnd()}\n\n${signature}` : input.text;
	const signatureBody = richHtml ?? escapeHtml(signature).replaceAll('\n', '<br>\n');
	const signatureHtml = `<div><br></div>\n<div data-email-signature="true">${signatureBody}</div>`;
	const sourceHtml = input.html?.trimEnd() ?? '';
	const html = sourceHtml
		? isCompleteDocument(sourceHtml)
			? insertBeforeBodyClose(sourceHtml, signatureHtml)
			: `${sourceHtml}\n${signatureHtml}`
		: richHtml
			? `${escapeHtml(input.text.trimEnd()).replaceAll('\n', '<br>\n')}\n${signatureHtml}`
			: null;

	return { text, html };
}
