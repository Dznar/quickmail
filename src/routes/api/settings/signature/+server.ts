import { json, type RequestHandler } from '@sveltejs/kit';
import {
	getEmailSignatureRecord,
	updateEmailSignatureRecord
} from '$lib/server/email-signature';

export const GET: RequestHandler = async ({ locals, platform }) => {
	const db = platform?.env.DB;
	if (!db || !locals.user) {
		return json({ error: 'Unauthorized' }, { status: 401 });
	}

	const record = await getEmailSignatureRecord(db, locals.user.id);
	return json(
		{ signature: record.text, signatureHtml: record.html },
		{ headers: { 'Cache-Control': 'no-store' } }
	);
};

export const PATCH: RequestHandler = async ({ request, locals, platform }) => {
	const db = platform?.env.DB;
	if (!db || !locals.user) {
		return json({ error: 'Unauthorized' }, { status: 401 });
	}

	let body: { signature?: unknown; signatureHtml?: unknown };
	try {
		body = (await request.json()) as { signature?: unknown; signatureHtml?: unknown };
	} catch {
		return json({ error: 'Invalid request' }, { status: 400 });
	}

	if (body.signature !== undefined && typeof body.signature !== 'string') {
		return json({ error: 'Signature must be text' }, { status: 400 });
	}
	if (
		body.signatureHtml !== undefined &&
		body.signatureHtml !== null &&
		typeof body.signatureHtml !== 'string'
	) {
		return json({ error: 'Signature HTML must be text' }, { status: 400 });
	}
	if (body.signature === undefined && body.signatureHtml === undefined) {
		return json({ error: 'Signature must be text' }, { status: 400 });
	}

	try {
		const saved = await updateEmailSignatureRecord(
			db,
			locals.user.id,
			{
				signature: body.signature as string | undefined,
				signatureHtml:
					body.signatureHtml === undefined
						? body.signature !== undefined
							? null
							: undefined
						: (body.signatureHtml as string | null)
			},
			platform?.env.ATTACHMENTS
		);
		return json(
			{ ok: true, signature: saved.text, signatureHtml: saved.html },
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (error) {
		return json(
			{ error: error instanceof Error ? error.message : 'Could not save signature' },
			{ status: 400 }
		);
	}
};
