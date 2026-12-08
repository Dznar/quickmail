import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import {
	extractSignatureImageIds,
	normalizeEmailSignature,
	normalizeSignaturePayload
} from '$lib/email-signature';
import type { EmailSignatureData } from '$lib/types';
import { allowedSignatureImageIds, pruneUnusedSignatureImages } from './signature-images';

export async function getEmailSignature(db: D1Database, userId: string): Promise<string> {
	const row = await db
		.prepare('SELECT email_signature FROM users WHERE id = ?')
		.bind(userId)
		.first<{ email_signature: string }>();

	return row?.email_signature ?? '';
}

export async function getEmailSignatureRecord(
	db: D1Database,
	userId: string
): Promise<EmailSignatureData> {
	const row = await db
		.prepare('SELECT email_signature, email_signature_html FROM users WHERE id = ?')
		.bind(userId)
		.first<{ email_signature: string; email_signature_html: string | null }>();

	return {
		text: row?.email_signature ?? '',
		html: row?.email_signature_html ?? null
	};
}

export async function updateEmailSignature(
	db: D1Database,
	userId: string,
	value: string,
	bucket?: R2Bucket
): Promise<string> {
	const saved = await updateEmailSignatureRecord(
		db,
		userId,
		{ signature: normalizeEmailSignature(value), signatureHtml: null },
		bucket
	);
	return saved.text;
}

export async function updateEmailSignatureRecord(
	db: D1Database,
	userId: string,
	input: { signature?: string | null; signatureHtml?: string | null },
	bucket?: R2Bucket
): Promise<EmailSignatureData> {
	const previous = await getEmailSignatureRecord(db, userId);
	const previousImageIds = extractSignatureImageIds(previous.html);

	const allowedImageIds =
		typeof input.signatureHtml === 'string' && input.signatureHtml.trim()
			? await allowedSignatureImageIds(db, userId, input.signatureHtml)
			: new Set<string>();

	const normalized = normalizeSignaturePayload(input, { allowedImageIds });

	await db
		.prepare('UPDATE users SET email_signature = ?, email_signature_html = ? WHERE id = ?')
		.bind(normalized.text, normalized.html, userId)
		.run();

	if (previousImageIds.length > 0) {
		await pruneUnusedSignatureImages(db, bucket, userId, previousImageIds);
	}

	return normalized;
}
