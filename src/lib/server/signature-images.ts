import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import {
	extractSignatureImageIds,
	isSupportedSignatureImageType,
	signatureImageContentId,
	signatureImageSrc
} from '$lib/email-signature';
import type { OutboundAttachmentInput } from '$lib/types';
import { bytesToBase64 } from './attachments';
import { MAX_ATTACHMENT_BYTES } from './constants';
import { chunkIds } from './d1-chunks';

export const MAX_STORED_SIGNATURE_IMAGES_PER_USER = 20;

export type SignatureImageRow = {
	id: string;
	user_id: string;
	filename: string;
	content_type: string;
	size_bytes: number;
	storage_key: string;
	created_at: string;
};

export type UploadedSignatureImage = {
	id: string;
	url: string;
	filename: string;
	contentType: string;
	sizeBytes: number;
};

function buildSignatureStorageKey(userId: string, imageId: string, filename: string): string {
	const safeName = filename.replace(/[^\w.\-()+ ]+/g, '_').slice(0, 120) || 'signature-image';
	return `signatures/${userId}/${imageId}/${safeName}`;
}

export async function listReferencedSignatureImageIds(
	db: D1Database,
	userId: string
): Promise<Set<string>> {
	const userRow = await db
		.prepare('SELECT email_signature_html FROM users WHERE id = ?')
		.bind(userId)
		.first<{ email_signature_html: string | null }>();
	const { results: addressRows } = await db
		.prepare('SELECT signature_html FROM addresses WHERE user_id = ? AND signature_html IS NOT NULL')
		.bind(userId)
		.all<{ signature_html: string | null }>();

	const referenced = new Set<string>();
	for (const id of extractSignatureImageIds(userRow?.email_signature_html)) referenced.add(id);
	for (const row of addressRows) {
		for (const id of extractSignatureImageIds(row.signature_html)) referenced.add(id);
	}
	return referenced;
}

export async function pruneUnusedSignatureImages(
	db: D1Database,
	bucket: R2Bucket | undefined,
	userId: string,
	candidateIds?: string[]
): Promise<void> {
	const referenced = await listReferencedSignatureImageIds(db, userId);

	let rows: SignatureImageRow[];
	if (candidateIds) {
		const unreferencedIds = candidateIds.filter((id) => !referenced.has(id));
		if (unreferencedIds.length === 0) return;
		rows = await listSignatureImagesByIds(db, userId, unreferencedIds);
	} else {
		const { results } = await db
			.prepare('SELECT * FROM signature_images WHERE user_id = ?')
			.bind(userId)
			.all<SignatureImageRow>();
		rows = results.filter((row) => !referenced.has(row.id));
	}

	if (rows.length === 0) return;

	for (const group of chunkIds(rows.map((row) => row.id))) {
		const placeholders = group.map(() => '?').join(', ');
		await db
			.prepare(`DELETE FROM signature_images WHERE user_id = ? AND id IN (${placeholders})`)
			.bind(userId, ...group)
			.run();
	}

	if (bucket) {
		await Promise.allSettled(rows.map((row) => bucket.delete(row.storage_key)));
	}
}

export async function insertSignatureImage(
	db: D1Database,
	bucket: R2Bucket,
	userId: string,
	input: { filename: string; type: string; bytes: Uint8Array }
): Promise<UploadedSignatureImage> {
	const contentType = input.type.trim().toLowerCase().split(';', 1)[0];
	if (!isSupportedSignatureImageType(contentType)) {
		throw new Error('Signature image must be PNG, JPEG, GIF, WebP, AVIF, or SVG');
	}
	if (input.bytes.byteLength === 0) {
		throw new Error('Image file is empty');
	}
	if (input.bytes.byteLength > MAX_ATTACHMENT_BYTES) {
		const limitMb = MAX_ATTACHMENT_BYTES / (1024 * 1024);
		throw new Error(`"${input.filename}" exceeds ${limitMb}MB limit`);
	}

	const countRow = await db
		.prepare('SELECT COUNT(*) AS count FROM signature_images WHERE user_id = ?')
		.bind(userId)
		.first<{ count: number }>();

	if ((countRow?.count ?? 0) >= MAX_STORED_SIGNATURE_IMAGES_PER_USER) {
		await pruneUnusedSignatureImages(db, bucket, userId);
		const afterPrune = await db
			.prepare('SELECT COUNT(*) AS count FROM signature_images WHERE user_id = ?')
			.bind(userId)
			.first<{ count: number }>();
		if ((afterPrune?.count ?? 0) >= MAX_STORED_SIGNATURE_IMAGES_PER_USER) {
			throw new Error(`Maximum ${MAX_STORED_SIGNATURE_IMAGES_PER_USER} signature images reached`);
		}
	}

	const id = crypto.randomUUID();
	const filename = input.filename.trim() || 'signature-image';
	const storageKey = buildSignatureStorageKey(userId, id, filename);

	await bucket.put(storageKey, input.bytes, {
		httpMetadata: { contentType },
		customMetadata: { filename }
	});

	try {
		await db
			.prepare(
				`INSERT INTO signature_images (id, user_id, filename, content_type, size_bytes, storage_key)
				 VALUES (?, ?, ?, ?, ?, ?)`
			)
			.bind(id, userId, filename, contentType, input.bytes.byteLength, storageKey)
			.run();
	} catch (error) {
		await bucket.delete(storageKey).catch(() => {});
		throw error;
	}

	return {
		id,
		url: signatureImageSrc(id),
		filename,
		contentType,
		sizeBytes: input.bytes.byteLength
	};
}

export async function getSignatureImageForUser(
	db: D1Database,
	userId: string,
	imageId: string
): Promise<SignatureImageRow | null> {
	return (
		(await db
			.prepare('SELECT * FROM signature_images WHERE id = ? AND user_id = ?')
			.bind(imageId, userId)
			.first<SignatureImageRow>()) ?? null
	);
}

export async function listSignatureImagesByIds(
	db: D1Database,
	userId: string,
	imageIds: string[]
): Promise<SignatureImageRow[]> {
	if (imageIds.length === 0) return [];
	const rows: SignatureImageRow[] = [];
	for (const group of chunkIds(imageIds)) {
		const placeholders = group.map(() => '?').join(', ');
		const { results } = await db
			.prepare(`SELECT * FROM signature_images WHERE user_id = ? AND id IN (${placeholders})`)
			.bind(userId, ...group)
			.all<SignatureImageRow>();
		rows.push(...results);
	}
	return rows;
}

export async function readSignatureImageBytes(
	bucket: R2Bucket,
	image: Pick<SignatureImageRow, 'storage_key'>
): Promise<Uint8Array | null> {
	const object = await bucket.get(image.storage_key);
	if (!object) return null;
	return new Uint8Array(await object.arrayBuffer());
}

export async function deleteSignatureImage(
	db: D1Database,
	bucket: R2Bucket,
	userId: string,
	imageId: string
): Promise<boolean> {
	const row = await getSignatureImageForUser(db, userId, imageId);
	if (!row) return false;
	await db.prepare('DELETE FROM signature_images WHERE id = ? AND user_id = ?').bind(imageId, userId).run();
	await bucket.delete(row.storage_key).catch(() => {});
	return true;
}

export async function allowedSignatureImageIds(
	db: D1Database,
	userId: string,
	signatureHtml: string | null | undefined
): Promise<Set<string>> {
	const ids = extractSignatureImageIds(signatureHtml);
	if (ids.length === 0) return new Set();
	const owned = await listSignatureImagesByIds(db, userId, ids);
	return new Set(owned.map((row) => row.id));
}

export async function readSignatureOutboundAttachments(
	db: D1Database,
	bucket: R2Bucket,
	userId: string,
	signatureHtml: string | null | undefined
): Promise<{ attachments: OutboundAttachmentInput[]; cidByImageId: Map<string, string> }> {
	const imageIds = extractSignatureImageIds(signatureHtml);
	const cidByImageId = new Map<string, string>();
	if (imageIds.length === 0) return { attachments: [], cidByImageId };

	const rows = await listSignatureImagesByIds(db, userId, imageIds);
	const byId = new Map(rows.map((row) => [row.id, row]));
	const attachments: OutboundAttachmentInput[] = [];

	for (const id of imageIds) {
		const row = byId.get(id);
		if (!row) continue;
		const bytes = await readSignatureImageBytes(bucket, row);
		if (!bytes) continue;

		const contentId = signatureImageContentId(row.id);
		cidByImageId.set(row.id, contentId);
		attachments.push({
			filename: row.filename,
			type: row.content_type,
			content: bytesToBase64(bytes),
			disposition: 'inline',
			contentId
		});
	}

	return { attachments, cidByImageId };
}
