import { error, json, type RequestHandler } from '@sveltejs/kit';
import {
	deleteSignatureImage,
	getSignatureImageForUser,
	readSignatureImageBytes
} from '$lib/server/signature-images';

export const GET: RequestHandler = async ({ params, locals, platform }) => {
	const db = platform?.env.DB;
	const bucket = platform?.env.ATTACHMENTS;
	if (!locals.user || !db || !bucket) {
		throw error(401, 'Unauthorized');
	}

	const image = await getSignatureImageForUser(db, locals.user.id, params.id!);
	if (!image) {
		throw error(404, 'Image not found');
	}

	const bytes = await readSignatureImageBytes(bucket, image);
	if (!bytes) {
		throw error(404, 'Image not found');
	}

	return new Response(new Uint8Array(bytes), {
		headers: {
			'Content-Type': image.content_type,
			'Content-Length': String(bytes.length),
			'Cache-Control': 'private, max-age=31536000, immutable',
			'Content-Security-Policy': 'sandbox',
			'X-Content-Type-Options': 'nosniff'
		}
	});
};

export const DELETE: RequestHandler = async ({ params, locals, platform }) => {
	const db = platform?.env.DB;
	const bucket = platform?.env.ATTACHMENTS;
	if (!locals.user || !db || !bucket) {
		return json({ error: 'Unauthorized' }, { status: 401 });
	}

	const removed = await deleteSignatureImage(db, bucket, locals.user.id, params.id!);
	if (!removed) {
		return json({ error: 'Image not found' }, { status: 404 });
	}

	return json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
};
