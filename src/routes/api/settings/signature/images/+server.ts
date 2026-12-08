import { json, type RequestHandler } from '@sveltejs/kit';
import { base64ToBytes } from '$lib/server/attachments';
import { insertSignatureImage } from '$lib/server/signature-images';

export const POST: RequestHandler = async ({ request, locals, platform }) => {
	const db = platform?.env.DB;
	const bucket = platform?.env.ATTACHMENTS;
	if (!db || !bucket || !locals.user) {
		return json({ error: 'Unauthorized' }, { status: 401 });
	}

	let filename = '';
	let type = '';
	let bytes: Uint8Array;

	const contentType = request.headers.get('content-type') ?? '';
	if (contentType.includes('multipart/form-data')) {
		let form: FormData;
		try {
			form = await request.formData();
		} catch {
			return json({ error: 'Invalid upload form' }, { status: 400 });
		}
		const file = form.get('file');
		if (!(file instanceof File)) {
			return json({ error: 'Image file is required' }, { status: 400 });
		}
		filename = file.name;
		type = file.type;
		bytes = new Uint8Array(await file.arrayBuffer());
	} else {
		let body: { filename?: unknown; type?: unknown; content?: unknown };
		try {
			body = (await request.json()) as { filename?: unknown; type?: unknown; content?: unknown };
		} catch {
			return json({ error: 'Invalid request' }, { status: 400 });
		}
		if (
			typeof body.filename !== 'string' ||
			typeof body.type !== 'string' ||
			typeof body.content !== 'string'
		) {
			return json({ error: 'Image filename, type, and content are required' }, { status: 400 });
		}
		filename = body.filename;
		type = body.type;
		try {
			bytes = base64ToBytes(body.content);
		} catch {
			return json({ error: 'Invalid image data' }, { status: 400 });
		}
	}

	try {
		const uploaded = await insertSignatureImage(db, bucket, locals.user.id, {
			filename,
			type,
			bytes
		});
		return json(uploaded, { status: 201, headers: { 'Cache-Control': 'no-store' } });
	} catch (error) {
		return json(
			{ error: error instanceof Error ? error.message : 'Could not upload image' },
			{ status: 400 }
		);
	}
};
