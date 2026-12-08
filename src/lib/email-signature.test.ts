import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
	appendEmailSignature,
	extractSignatureImageIds,
	MAX_EMAIL_SIGNATURE_LENGTH,
	MAX_SIGNATURE_IMAGES,
	normalizeEmailSignature,
	normalizeSignaturePayload,
	parseMailboxSignature,
	pickEmailSignature,
	plainTextToSignatureHtml,
	renderSignatureHtmlForEmail,
	resolveEmailSignature,
	sanitizeSignatureHtml,
	signatureHtmlToPlainText,
	signatureImageContentId
} from './email-signature';

	describe('email signatures', () => {
	test('normalizes line endings and trailing whitespace', () => {
		assert.equal(
			normalizeEmailSignature('  Best,  \r\nEmmanuel  \r\n'),
			'Best,\nEmmanuel'
		);
	});

	test('appends a sign-off to plain text and HTML', () => {
		assert.deepEqual(
			appendEmailSignature({
				text: 'Hello there',
				html: '<p>Hello there</p>',
				signature: 'Best,\nEmmanuel'
			}),
			{
				text: 'Hello there\n\nBest,\nEmmanuel',
				html:
					'<p>Hello there</p>\n<div><br></div>\n<div data-email-signature="true">Best,<br>\nEmmanuel</div>'
			}
		);
	});

	test('escapes signature text before adding it to HTML', () => {
		const result = appendEmailSignature({
			text: 'Hello',
			html: '<p>Hello</p>',
			signature: '<Emmanuel & Co>'
		});

		assert.match(result.html ?? '', /&lt;Emmanuel &amp; Co&gt;/);
		assert.doesNotMatch(result.html ?? '', /<Emmanuel & Co>/);
	});

	test('keeps the signature inside a complete HTML document', () => {
		const result = appendEmailSignature({
			text: 'Hello',
			html: '<!doctype html><html><body><p>Hello</p></body></html>',
			signature: 'Best,\nEmmanuel'
		});

		assert.match(result.html ?? '', /data-email-signature="true"[\s\S]*<\/body><\/html>$/);
		assert.doesNotMatch(result.html ?? '', /<\/html>[\s\S]+data-email-signature/);
	});

	test('finds the closing body tag whatever its case', () => {
		const result = appendEmailSignature({
			text: 'Hello',
			html: '<HTML><BODY><p>Hello</p></BODY ></HTML>',
			signature: 'Best'
		});

		assert.match(result.html ?? '', /data-email-signature="true">Best<\/div>\n<\/BODY ><\/HTML>$/);
	});

	test('keeps dollar signs in the signature literal inside a document', () => {
		const result = appendEmailSignature({
			text: 'Hello',
			html: '<html><body><p>Hello</p></body></html>',
			signature: 'Plans from $5 — $& $$ $1'
		});

		assert.match(result.html ?? '', /Plans from \$5 — \$&amp; \$\$ \$1<\/div>\n<\/body><\/html>$/);
	});

	test('appends after a fragment that quotes a complete document, as a forward does', () => {
		const forwarded =
			'<p>See below</p><div class="gmail_quote"><html><body><p>Original</p></body></html></div>';
		const result = appendEmailSignature({ text: 'See below', html: forwarded, signature: 'Best' });

		assert.equal(
			result.html,
			`${forwarded}\n<div><br></div>\n<div data-email-signature="true">Best</div>`
		);
	});

	test('appends after a forward whose note is itself a complete document', () => {
		const forwarded =
			'<html><body><p>Note</p></body></html><div class="gmail_quote"><html><body><p>Original</p></body></html></div>';
		const result = appendEmailSignature({ text: 'Note', html: forwarded, signature: 'Best' });

		assert.equal(
			result.html,
			`${forwarded}\n<div><br></div>\n<div data-email-signature="true">Best</div>`
		);
	});

	test('uses the outer closing body tag when a document quotes another', () => {
		const result = appendEmailSignature({
			text: 'Hi',
			html: '<!DOCTYPE html><html><body><p>Hi</p><blockquote><html><body>Old</body></html></blockquote></body></html>',
			signature: 'Best'
		});

		assert.match(
			result.html ?? '',
			/<\/blockquote><div><br><\/div>\n<div data-email-signature="true">Best<\/div>\n<\/body><\/html>$/
		);
	});

	test('ends a document whose own closing body tag is omitted, not the message it quotes', () => {
		const result = appendEmailSignature({
			text: 'Hi',
			html: '<html><body>Hi<blockquote><html><body>Old</body></html></blockquote></html>',
			signature: 'Best'
		});

		assert.match(result.html ?? '', /<\/blockquote><div><br><\/div>\n<div data-email-signature="true">Best<\/div>\n<\/html>$/);
	});

	test('ignores a closing body tag inside a trailing comment', () => {
		const result = appendEmailSignature({
			text: 'Hi',
			html: '<html><body>Hi</body><!-- </body> --></html>',
			signature: 'Best'
		});

		assert.match(result.html ?? '', /<!-- <\/body> --><div><br><\/div>\n<div data-email-signature="true">Best<\/div>\n<\/html>$/);
	});

	test('stays inside a document that has no closing body tag', () => {
		const result = appendEmailSignature({
			text: 'Hi',
			html: '<html><body><p>Hi</p></html>',
			signature: 'Best'
		});

		assert.match(result.html ?? '', /<p>Hi<\/p><div><br><\/div>\n<div data-email-signature="true">Best<\/div>\n<\/html>$/);
	});

	test('treats a document without </html>, or with a leading comment or XML declaration, as a document', () => {
		for (const [html, expected] of [
			['<html><body>hi</body>', /hi<div><br><\/div>\n<div data-email-signature="true">Best<\/div>\n<\/body>$/],
			['<!-- c --><html><body>hi</body></html>', /hi<div><br><\/div>\n<div data-email-signature="true">Best<\/div>\n<\/body><\/html>$/],
			[
				'<?xml version="1.0"?>\n<!DOCTYPE html><html><body>hi</body></html>',
				/hi<div><br><\/div>\n<div data-email-signature="true">Best<\/div>\n<\/body><\/html>$/
			]
		] as const) {
			assert.match(appendEmailSignature({ text: 'hi', html, signature: 'Best' }).html ?? '', expected, html);
		}
	});

	test('appends after an unterminated leading comment', () => {
		const html = '<!-- open <html><body>hi</body></html>';
		assert.equal(
			appendEmailSignature({ text: 'hi', html, signature: 'Best' }).html,
			`${html}\n<div><br></div>\n<div data-email-signature="true">Best</div>`
		);
	});

	test('leaves the message unchanged when the signature is empty', () => {
		assert.deepEqual(
			appendEmailSignature({ text: 'Hello', html: '<p>Hello</p>', signature: '   ' }),
			{ text: 'Hello', html: '<p>Hello</p>' }
		);
	});

	test('picks a mailbox signature over the account signature', () => {
		assert.equal(pickEmailSignature('Support', 'Best,\nEmmanuel'), 'Support');
		assert.equal(pickEmailSignature('  ', 'Best,\nEmmanuel'), 'Best,\nEmmanuel');
		assert.equal(pickEmailSignature(null, ''), '');
	});

	test('rejects mailbox signatures over the character limit', () => {
		assert.equal(parseMailboxSignature('  Best  '), 'Best');
		assert.equal(parseMailboxSignature('   '), null);
		assert.equal(parseMailboxSignature('x'.repeat(MAX_EMAIL_SIGNATURE_LENGTH))?.length, 1000);
		assert.throws(
			() => parseMailboxSignature('x'.repeat(MAX_EMAIL_SIGNATURE_LENGTH + 1)),
			/1000 characters or fewer/
		);
	});

	test('sanitizes signature HTML while preserving positioned uploaded images and safe formatting', () => {
		const raw =
			'<div onclick="alert(1)"><b>Best,</b></div>' +
			'<div>Jane Doe</div>' +
			'<div><img data-sig-image="img-1" src="/evil" alt="Acme Logo" width="180" onerror="x()" style="position:fixed"></div>' +
			'<div><a href="https://acme.test" onclick="evil()">acme.test</a></div>' +
			'<script>alert(1)</script>' +
			'<img src="https://tracker.evil/pixel.png">' +
			'<a href="javascript:alert(1)">bad link</a>';

		const sanitized = sanitizeSignatureHtml(raw, { allowedImageIds: new Set(['img-1']) });

		assert.equal(
			sanitized,
			'<div><b>Best,</b></div>' +
				'<div>Jane Doe</div>' +
				'<div><img data-sig-image="img-1" src="/api/settings/signature/images/img-1" alt="Acme Logo" width="180" style="width:180px;max-width:100%;height:auto;vertical-align:middle;"></div>' +
				'<div><a href="https://acme.test">acme.test</a></div>' +
				'bad link'
		);
	});

	test('strips signature images that are not in allowedImageIds', () => {
		const raw =
			'<div>Best,</div>' +
			'<div><img data-sig-image="foreign-img" src="/api/settings/signature/images/foreign-img" alt="x"></div>';
		const sanitized = sanitizeSignatureHtml(raw, { allowedImageIds: new Set(['owned-img']) });
		assert.equal(sanitized, '<div>Best,</div>');
	});

	test('extracts plain text cleanly around positioned images and round-trips plain text', () => {
		const html =
			'<div>Best regards,</div><div>Jane Doe</div><div><img data-sig-image="img-1" src="/api/settings/signature/images/img-1" alt="Logo"></div><div>Acme Inc.</div>';
		assert.equal(signatureHtmlToPlainText(html), 'Best regards,\nJane Doe\nAcme Inc.');
		assert.equal(
			plainTextToSignatureHtml('Best,\n\nJane'),
			'<div>Best,</div><div><br></div><div>Jane</div>'
		);
		assert.equal(
			signatureHtmlToPlainText('<div><img data-sig-image="img-1" src="/api/settings/signature/images/img-1" alt="Logo"></div>'),
			''
		);
	});

	test('renders signature images to cid references in order and drops missing ids', () => {
		const html =
			'<div>Best,</div>' +
			'<div><img data-sig-image="img-1" src="/api/settings/signature/images/img-1" alt="Logo" width="160"></div>' +
			'<div><img data-sig-image="img-2" src="/api/settings/signature/images/img-2" alt="Badge"></div>' +
			'<div><img data-sig-image="img-1" src="/api/settings/signature/images/img-1" alt="Logo" width="160"></div>';

		assert.deepEqual(extractSignatureImageIds(html), ['img-1', 'img-2']);

		const cidMap = new Map([['img-1', signatureImageContentId('img-1')]]);
		const rendered = renderSignatureHtmlForEmail(html, cidMap);
		assert.equal(
			rendered,
			'<div>Best,</div>' +
				'<div><img src="cid:sig-img-1@quickinbox" alt="Logo" width="160" style="width:160px;max-width:100%;height:auto;vertical-align:middle;"></div>' +
				'<div></div>' +
				'<div><img src="cid:sig-img-1@quickinbox" alt="Logo" width="160" style="width:160px;max-width:100%;height:auto;vertical-align:middle;"></div>'
		);
	});

	test('appends rich HTML signature with inline cid image to HTML and text-only messages', () => {
		const sigHtml =
			'<div>Best,</div><div><img src="cid:sig-img-1@quickinbox" alt="Logo" width="180" style="width:180px;max-width:100%;height:auto;vertical-align:middle;"></div><div>Acme</div>';

		const htmlMessage = appendEmailSignature({
			text: 'Hello',
			html: '<p>Hello</p>',
			signature: 'Best,\nAcme',
			signatureHtml: sigHtml
		});
		assert.equal(htmlMessage.text, 'Hello\n\nBest,\nAcme');
		assert.equal(
			htmlMessage.html,
			`<p>Hello</p>\n<div><br></div>\n<div data-email-signature="true">${sigHtml}</div>`
		);

		const textOnlyMessage = appendEmailSignature({
			text: 'Hello',
			html: null,
			signature: 'Best,\nAcme',
			signatureHtml: sigHtml
		});
		assert.equal(textOnlyMessage.text, 'Hello\n\nBest,\nAcme');
		assert.equal(
			textOnlyMessage.html,
			`Hello\n<div><br></div>\n<div data-email-signature="true">${sigHtml}</div>`
		);
	});

	test('handles image-only signatures without adding trailing blank lines to plain text', () => {
		const sigHtml =
			'<div><img src="cid:sig-img-1@quickinbox" alt="Logo" width="180" style="width:180px;max-width:100%;height:auto;vertical-align:middle;"></div>';
		const result = appendEmailSignature({
			text: 'Hello',
			html: '<p>Hello</p>',
			signature: '',
			signatureHtml: sigHtml
		});
		assert.equal(result.text, 'Hello');
		assert.equal(
			result.html,
			`<p>Hello</p>\n<div><br></div>\n<div data-email-signature="true">${sigHtml}</div>`
		);
	});

	test('resolves mailbox signature as a unit over account signature', () => {
		assert.deepEqual(
			resolveEmailSignature(
				{ text: 'Support', html: null },
				{ text: 'Default', html: '<div><img data-sig-image="img-1" src="/api/settings/signature/images/img-1" alt="Logo"></div>' }
			),
			{ text: 'Support', html: null }
		);
		assert.deepEqual(
			resolveEmailSignature(
				{ text: null, html: '<div><img data-sig-image="img-2" src="/api/settings/signature/images/img-2" alt="Badge"></div>' },
				{ text: 'Default', html: null }
			),
			{
				text: '',
				html: '<div><img data-sig-image="img-2" src="/api/settings/signature/images/img-2" alt="Badge"></div>'
			}
		);
		assert.deepEqual(
			resolveEmailSignature(
				{ text: '  ', html: null },
				{ text: 'Default', html: '<div><b>Default</b></div>' }
			),
			{ text: 'Default', html: '<div><b>Default</b></div>' }
		);
	});

	test('normalizes signature payload and enforces image count limit', () => {
		const plain = normalizeSignaturePayload({
			signature: 'Best,\nJane',
			signatureHtml: '<div>Best,</div><div>Jane</div>'
		});
		assert.deepEqual(plain, { text: 'Best,\nJane', html: null });

		const tooManyImages = Array.from(
			{ length: MAX_SIGNATURE_IMAGES + 1 },
			(_, idx) => `<img data-sig-image="img-${idx}" src="/api/settings/signature/images/img-${idx}">`
		).join('');
		assert.throws(
			() => normalizeSignaturePayload({ signatureHtml: tooManyImages }),
			/at most 5 images/
		);
	});
});
