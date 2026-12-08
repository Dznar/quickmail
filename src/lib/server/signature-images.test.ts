import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { R2Bucket } from '@cloudflare/workers-types';
import { signatureImageContentId } from '../email-signature';
import { updateAddress } from './domains';
import { getEmailSignatureRecord, updateEmailSignatureRecord } from './email-signature';
import {
	getSignatureImageForUser,
	insertSignatureImage,
	readSignatureImageBytes,
	readSignatureOutboundAttachments
} from './signature-images';
import { createTestDb, insertTestUser } from './test-db';

function memoryBucket(): { bucket: R2Bucket; store: Map<string, Uint8Array> } {
	const store = new Map<string, Uint8Array>();
	const bucket = {
		async put(key: string, value: Uint8Array | ArrayBuffer | string) {
			const bytes =
				value instanceof Uint8Array
					? value
					: typeof value === 'string'
						? new TextEncoder().encode(value)
						: new Uint8Array(value);
			store.set(key, new Uint8Array(bytes));
			return null;
		},
		async get(key: string) {
			const bytes = store.get(key);
			if (!bytes) return null;
			return {
				async arrayBuffer() {
					return bytes.slice().buffer;
				}
			};
		},
		async delete(key: string) {
			store.delete(key);
		}
	} as unknown as R2Bucket;
	return { bucket, store };
}

describe('signature images', () => {
	test('stores, scopes, reads, and prunes signature images on save', async () => {
		const { db, sqlite } = createTestDb();
		insertTestUser(sqlite, 'user-1');
		insertTestUser(sqlite, 'user-2');
		const { bucket, store } = memoryBucket();

		const pngBytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
		const uploaded = await insertSignatureImage(db, bucket, 'user-1', {
			filename: 'logo.png',
			type: 'image/png',
			bytes: pngBytes
		});

		assert.equal(uploaded.url, `/api/settings/signature/images/${uploaded.id}`);
		assert.equal(store.size, 1);

		const ownedRow = await getSignatureImageForUser(db, 'user-1', uploaded.id);
		assert.ok(ownedRow);
		assert.equal(await getSignatureImageForUser(db, 'user-2', uploaded.id), null);
		assert.deepEqual(await readSignatureImageBytes(bucket, ownedRow), pngBytes);

		const saved = await updateEmailSignatureRecord(
			db,
			'user-1',
			{
				signature: 'Best,\nAcme',
				signatureHtml: `<div>Best,</div><div><img data-sig-image="${uploaded.id}" src="${uploaded.url}" alt="logo.png" width="180"></div><div>Acme</div>`
			},
			bucket
		);

		assert.equal(saved.text, 'Best,\nAcme');
		assert.match(saved.html ?? '', new RegExp(`data-sig-image="${uploaded.id}"`));
		assert.deepEqual(await getEmailSignatureRecord(db, 'user-1'), saved);

		const outbound = await readSignatureOutboundAttachments(db, bucket, 'user-1', saved.html);
		assert.equal(outbound.attachments.length, 1);
		assert.equal(outbound.attachments[0].disposition, 'inline');
		assert.equal(outbound.attachments[0].contentId, signatureImageContentId(uploaded.id));
		assert.equal(outbound.cidByImageId.get(uploaded.id), signatureImageContentId(uploaded.id));

		// Saving an empty signature prunes the previously referenced image from D1 & R2.
		await updateEmailSignatureRecord(db, 'user-1', { signature: '', signatureHtml: null }, bucket);
		assert.equal(await getSignatureImageForUser(db, 'user-1', uploaded.id), null);
		assert.equal(store.size, 0);
	});

	test('drops foreign signature image references when saving', async () => {
		const { db, sqlite } = createTestDb();
		insertTestUser(sqlite, 'user-1');
		insertTestUser(sqlite, 'user-2');
		const { bucket } = memoryBucket();

		const foreign = await insertSignatureImage(db, bucket, 'user-2', {
			filename: 'secret.png',
			type: 'image/png',
			bytes: Uint8Array.of(1, 2, 3)
		});

		const saved = await updateEmailSignatureRecord(
			db,
			'user-1',
			{
				signature: 'Hi',
				signatureHtml: `<div>Hi</div><div><img data-sig-image="${foreign.id}" src="${foreign.url}" alt="secret"></div>`
			},
			bucket
		);

		assert.equal(saved.text, 'Hi');
		assert.equal(saved.html, null);
	});

	test('supports per-address rich signatures with inline images', async () => {
		const { db, sqlite } = createTestDb();
		insertTestUser(sqlite, 'user-1');
		sqlite.query(`INSERT INTO domains (id, name) VALUES ('dom-1', 'example.com')`).run();
		sqlite
			.query(
				`INSERT INTO addresses (id, user_id, domain_id, address, is_default)
				 VALUES ('addr-1', 'user-1', 'dom-1', 'support@example.com', 1)`
			)
			.run();
		const { bucket, store } = memoryBucket();

		const uploaded = await insertSignatureImage(db, bucket, 'user-1', {
			filename: 'support.png',
			type: 'image/png',
			bytes: Uint8Array.of(1, 2, 3, 4)
		});

		const updated = await updateAddress(db, 'user-1', 'addr-1', {
			signature: 'Support Team',
			signatureHtml: `<div>Support Team</div><div><img data-sig-image="${uploaded.id}" src="${uploaded.url}" alt="support.png" width="120"></div>`,
			bucket
		});

		assert.equal(updated.signature, 'Support Team');
		assert.match(updated.signature_html ?? '', new RegExp(`data-sig-image="${uploaded.id}"`));
		assert.equal(store.size, 1);

		await updateAddress(db, 'user-1', 'addr-1', {
			signature: '',
			signatureHtml: null,
			bucket
		});
		assert.equal(store.size, 0);
	});

	test('rejects unsupported file types and empty uploads', async () => {
		const { db, sqlite } = createTestDb();
		insertTestUser(sqlite, 'user-1');
		const { bucket } = memoryBucket();

		await assert.rejects(
			insertSignatureImage(db, bucket, 'user-1', {
				filename: 'doc.pdf',
				type: 'application/pdf',
				bytes: Uint8Array.of(1, 2)
			}),
			/PNG, JPEG, GIF, WebP/
		);
		await assert.rejects(
			insertSignatureImage(db, bucket, 'user-1', {
				filename: 'empty.png',
				type: 'image/png',
				bytes: new Uint8Array(0)
			}),
			/empty/
		);
	});
});
