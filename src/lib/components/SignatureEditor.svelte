<script lang="ts">
	import Icon from './Icon.svelte';
	import Tooltip from './Tooltip.svelte';
	import { MAX_ATTACHMENT_BYTES } from '$lib/constants';
	import {
		MAX_EMAIL_SIGNATURE_LENGTH,
		MAX_SIGNATURE_IMAGES,
		extractSignatureImageIds,
		isSupportedSignatureImageType,
		plainTextToSignatureHtml,
		sanitizeSignatureHtml,
		signatureHasRichFormatting,
		signatureHtmlToPlainText
	} from '$lib/email-signature';
	import { t } from '$lib/i18n';

	let {
		text = $bindable(''),
		html = $bindable<string | null>(null),
		placeholder = 'Best,\nEmmanuel',
		ariaLabel,
		compact = false,
		disabled = false,
		onCommit
	}: {
		text?: string;
		html?: string | null;
		placeholder?: string;
		ariaLabel?: string;
		compact?: boolean;
		disabled?: boolean;
		onCommit?: (value: { text: string; html: string | null }) => void | Promise<void>;
	} = $props();

	let shell = $state<HTMLDivElement | null>(null);
	let editor: HTMLDivElement | null = null;
	let fileInput = $state<HTMLInputElement | null>(null);

	let uploading = $state(false);
	let uploadError = $state('');
	let selectedImageId = $state<string | null>(null);
	let selectedImageLabel = $state('');
	let selectedImageWidth = $state<number | null>(null);

	let savedRange: Range | null = null;
	let lastSyncedKey = '';
	let pickingFile = false;

	const IMAGE_SIZES = $derived([
		{ label: t('settings.imageSmall'), width: 100 },
		{ label: t('settings.imageMedium'), width: 180 },
		{ label: t('settings.imageLarge'), width: 280 },
		{ label: t('settings.imageOriginal'), width: null }
	]);

	function computeInitialHtml(nextText: string, nextHtml: string | null): string {
		if (nextHtml?.trim()) return nextHtml;
		return nextText.trim() ? plainTextToSignatureHtml(nextText) : '';
	}

	/** Keep external updates (loads/saves) in sync without resetting the user's caret while typing. */
	function hydrateEditor(node: HTMLDivElement, externalKey: string) {
		const apply = (key: string) => {
			if (key === lastSyncedKey) return;
			lastSyncedKey = key;
			const targetHtml = computeInitialHtml(text, html);
			if (node.innerHTML !== targetHtml) {
				node.innerHTML = targetHtml;
			}
			for (const img of node.querySelectorAll('img')) {
				img.draggable = false;
			}
		};

		editor = node;
		apply(externalKey);

		return {
			update(nextKey: string) {
				apply(nextKey);
			},
			destroy() {
				if (editor === node) editor = null;
			}
		};
	}

	const externalKey = $derived(`${text}\0${html ?? ''}`);

	function saveSelection() {
		if (!editor) return;
		const selection = window.getSelection();
		if (!selection || selection.rangeCount === 0) return;
		const range = selection.getRangeAt(0);
		if (editor.contains(range.commonAncestorContainer)) {
			savedRange = range.cloneRange();
		}
	}

	function restoreSelection(): Selection | null {
		if (!editor) return null;
		editor.focus();
		const selection = window.getSelection();
		if (!selection) return null;

		if (savedRange && editor.contains(savedRange.commonAncestorContainer)) {
			selection.removeAllRanges();
			selection.addRange(savedRange);
			return selection;
		}

		const endRange = document.createRange();
		endRange.selectNodeContents(editor);
		endRange.collapse(false);
		selection.removeAllRanges();
		selection.addRange(endRange);
		savedRange = endRange.cloneRange();
		return selection;
	}

	function syncFromDom() {
		if (!editor) return;
		const rawHtml = editor.innerHTML;
		const plain = signatureHtmlToPlainText(rawHtml);
		const sanitized = sanitizeSignatureHtml(rawHtml);
		const nextHtml = sanitized && signatureHasRichFormatting(sanitized) ? sanitized : null;

		text = plain;
		html = nextHtml;
		lastSyncedKey = `${plain}\0${nextHtml ?? ''}`;

		if (selectedImageId && !editor.querySelector(`img[data-sig-image="${CSS.escape(selectedImageId)}"]`)) {
			clearSelectedImage();
		}
	}

	function handleInput() {
		uploadError = '';
		saveSelection();
		syncFromDom();
	}

	function handlePaste(event: ClipboardEvent) {
		const imageFile = Array.from(event.clipboardData?.files ?? []).find((file) =>
			isSupportedSignatureImageType(file.type)
		);
		const pastedText = event.clipboardData?.getData('text/plain') ?? '';

		if (imageFile && !pastedText) {
			event.preventDefault();
			void uploadAndInsertImage(imageFile);
			return;
		}

		event.preventDefault();
		document.execCommand('insertText', false, pastedText);
		syncFromDom();
	}

	function exec(command: string, value?: string) {
		if (disabled) return;
		restoreSelection();
		document.execCommand(command, false, value);
		saveSelection();
		syncFromDom();
	}

	type EditorTool = {
		icon: string;
		command: string;
		label: string;
		prompt?: boolean;
	};

	const tools = $derived<EditorTool[]>([
		{ icon: 'bold', command: 'bold', label: t('editor.bold') },
		{ icon: 'italic', command: 'italic', label: t('editor.italic') },
		{ icon: 'underline', command: 'underline', label: t('editor.underline') },
		{ icon: 'link', command: 'createLink', label: t('editor.link'), prompt: true }
	]);

	function handleTool(tool: EditorTool) {
		if (disabled) return;
		if (tool.prompt) {
			const url = window.prompt(t('editor.linkUrl'));
			if (url) exec('createLink', url);
			return;
		}
		exec(tool.command);
	}

	function openImagePicker() {
		if (disabled || uploading) return;
		saveSelection();
		pickingFile = true;
		fileInput?.click();
	}

	function measureImageWidth(url: string): Promise<number | null> {
		return new Promise((resolve) => {
			const probe = new Image();
			probe.onload = () => {
				if (!probe.naturalWidth) {
					resolve(null);
					return;
				}
				resolve(Math.max(24, Math.min(probe.naturalWidth, 180)));
			};
			probe.onerror = () => resolve(null);
			probe.src = url;
		});
	}

	function applyImageWidth(img: HTMLImageElement, width: number | null) {
		if (width !== null) {
			img.setAttribute('width', String(width));
			img.style.cssText = `width:${width}px;max-width:100%;height:auto;vertical-align:middle;`;
		} else {
			img.removeAttribute('width');
			img.style.cssText = 'max-width:100%;height:auto;vertical-align:middle;';
		}
	}

	function selectImageElement(img: HTMLImageElement) {
		clearSelectedImage();
		const id = img.getAttribute('data-sig-image');
		if (!id) return;
		img.classList.add('sig-img-selected');
		selectedImageId = id;
		selectedImageLabel = img.getAttribute('alt') || 'Image';
		const parsed = Number.parseInt(img.getAttribute('width') ?? '', 10);
		selectedImageWidth = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
	}

	function clearSelectedImage() {
		if (editor) {
			for (const img of editor.querySelectorAll('img.sig-img-selected')) {
				img.classList.remove('sig-img-selected');
			}
		}
		selectedImageId = null;
		selectedImageLabel = '';
		selectedImageWidth = null;
	}

	function handleEditorClick(event: MouseEvent) {
		const target = event.target as HTMLElement | null;
		if (target instanceof HTMLImageElement && target.hasAttribute('data-sig-image')) {
			selectImageElement(target);
			return;
		}
		clearSelectedImage();
		saveSelection();
	}

	function resizeSelectedImage(width: number | null) {
		if (!editor || !selectedImageId || disabled) return;
		const img = editor.querySelector(
			`img[data-sig-image="${CSS.escape(selectedImageId)}"]`
		) as HTMLImageElement | null;
		if (!img) return;
		applyImageWidth(img, width);
		selectedImageWidth = width;
		syncFromDom();
		void onCommit?.({ text, html });
	}

	function removeSelectedImage() {
		if (!editor || !selectedImageId || disabled) return;
		const img = editor.querySelector(
			`img[data-sig-image="${CSS.escape(selectedImageId)}"]`
		) as HTMLImageElement | null;
		img?.remove();
		clearSelectedImage();
		syncFromDom();
		void onCommit?.({ text, html });
	}

	async function uploadAndInsertImage(file: File) {
		uploadError = '';

		const mimeType = file.type.toLowerCase();
		if (!isSupportedSignatureImageType(mimeType)) {
			uploadError = t('settings.invalidImageType');
			return;
		}
		if (file.size > MAX_ATTACHMENT_BYTES) {
			const limitMb = MAX_ATTACHMENT_BYTES / (1024 * 1024);
			uploadError = t('settings.imageTooLarge', { limit: limitMb });
			return;
		}
		const currentIds = extractSignatureImageIds(editor?.innerHTML ?? html);
		if (currentIds.length >= MAX_SIGNATURE_IMAGES) {
			uploadError = t('settings.maxSignatureImages', { count: MAX_SIGNATURE_IMAGES });
			return;
		}

		uploading = true;
		try {
			const form = new FormData();
			form.append('file', file);
			const res = await fetch('/api/settings/signature/images', {
				method: 'POST',
				body: form
			});
			const body = (await res.json()) as {
				id?: string;
				url?: string;
				filename?: string;
				error?: string;
			};
			if (!res.ok || !body.id || !body.url) {
				uploadError = body.error ?? t('settings.couldNotUploadImage');
				return;
			}

			const defaultWidth = await measureImageWidth(body.url);
			const selection = restoreSelection();
			if (!editor || !selection) return;

			const img = document.createElement('img');
			img.setAttribute('data-sig-image', body.id);
			img.src = body.url;
			img.alt = body.filename || file.name;
			img.draggable = false;
			applyImageWidth(img, defaultWidth);

			const range = selection.rangeCount > 0 ? selection.getRangeAt(0) : document.createRange();
			if (!editor.contains(range.commonAncestorContainer)) {
				range.selectNodeContents(editor);
				range.collapse(false);
			}
			range.deleteContents();
			range.insertNode(img);

			const after = document.createRange();
			after.setStartAfter(img);
			after.collapse(true);
			selection.removeAllRanges();
			selection.addRange(after);
			savedRange = after.cloneRange();

			selectImageElement(img);
			syncFromDom();
			void onCommit?.({ text, html });
		} catch {
			uploadError = t('common.networkError');
		} finally {
			uploading = false;
			if (fileInput) fileInput.value = '';
		}
	}

	async function handleFileChange(files: FileList | null) {
		pickingFile = false;
		const file = files?.[0];
		if (!file) return;
		await uploadAndInsertImage(file);
	}

	function handleFocusOut(event: FocusEvent) {
		saveSelection();
		if (disabled || !onCommit || uploading || pickingFile) return;
		const nextTarget = event.relatedTarget as Node | null;
		if (nextTarget && shell?.contains(nextTarget)) return;
		void onCommit({ text, html });
	}
</script>

<div
	bind:this={shell}
	class="sig-shell"
	class:compact
	class:disabled
	onfocusout={handleFocusOut}
>
	<div class="sig-toolbar">
		<div class="sig-format-tools">
			{#each tools as tool (tool.command)}
				<Tooltip text={tool.label}>
					<button
						type="button"
						class="icon-btn sig-tool-btn"
						aria-label={tool.label}
						{disabled}
						onmousedown={(event) => event.preventDefault()}
						onclick={() => handleTool(tool)}
					>
						<Icon name={tool.icon} size={15} />
					</button>
				</Tooltip>
			{/each}
		</div>

		<button
			type="button"
			class="sig-attach-btn"
			disabled={disabled || uploading}
			onmousedown={(event) => {
				event.preventDefault();
				saveSelection();
			}}
			onclick={openImagePicker}
		>
			<Icon name="attachment-2" size={14} />
			<span>{uploading ? t('settings.uploadingImage') : t('settings.attachImage')}</span>
		</button>

		<input
			bind:this={fileInput}
			type="file"
			accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/avif"
			class="hidden"
			oncancel={() => (pickingFile = false)}
			onchange={(event) => void handleFileChange(event.currentTarget.files)}
		/>
	</div>

	<div
		use:hydrateEditor={externalKey}
		contenteditable={disabled ? 'false' : 'true'}
		role="textbox"
		aria-multiline="true"
		aria-label={ariaLabel ?? t('settings.signature')}
		class="sig-editor"
		data-placeholder={placeholder}
		oninput={handleInput}
		onpaste={handlePaste}
		onclick={handleEditorClick}
		onkeyup={saveSelection}
		onmouseup={saveSelection}
	></div>

	{#if selectedImageId}
		<div class="sig-image-bar" role="toolbar" aria-label={t('settings.imageSize')}>
			<span class="sig-image-name" title={selectedImageLabel}>{selectedImageLabel}</span>
			<div class="sig-image-controls">
				{#each IMAGE_SIZES as preset (preset.label)}
					<button
						type="button"
						class="sig-size-btn"
						class:active={selectedImageWidth === preset.width}
						{disabled}
						onmousedown={(event) => event.preventDefault()}
						onclick={() => resizeSelectedImage(preset.width)}
					>
						{preset.label}
					</button>
				{/each}
				<button
					type="button"
					class="sig-remove-btn"
					aria-label={t('settings.removeImage')}
					{disabled}
					onmousedown={(event) => event.preventDefault()}
					onclick={removeSelectedImage}
				>
					<Icon name="delete-bin-line" size={14} />
				</button>
			</div>
		</div>
	{/if}
</div>

{#if uploadError}
	<p class="sig-error">{uploadError}</p>
{/if}

<style>
	.sig-shell {
		overflow: hidden;
		border-radius: 0.75rem;
		background: var(--color-surface-muted);
		box-shadow: inset 0 0 0 1px var(--color-line);
		transition: box-shadow 0.15s;
	}

	.sig-shell:focus-within {
		box-shadow: inset 0 0 0 1px var(--color-focus-line), 0 0 0 3px var(--color-focus-halo);
	}

	.sig-shell.compact {
		border-radius: 0.625rem;
	}

	.sig-shell.disabled {
		opacity: 0.65;
	}

	.sig-toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.375rem;
		padding: 0.375rem 0.5rem;
		box-shadow: inset 0 -1px 0 var(--color-line);
	}

	.sig-format-tools {
		display: flex;
		align-items: center;
		gap: 0.125rem;
	}

	.sig-tool-btn {
		width: 1.75rem;
		height: 1.75rem;
	}

	.sig-attach-btn {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		padding: 0.25rem 0.625rem;
		border-radius: 9999px;
		font-size: 0.75rem;
		font-weight: 500;
		color: var(--color-text-secondary);
		background: var(--color-surface);
		box-shadow: inset 0 0 0 1px var(--color-line);
		transition: background 0.15s, color 0.15s;
	}

	.sig-attach-btn:hover:not(:disabled) {
		color: var(--color-text);
		background: var(--color-surface-hover);
	}

	.sig-attach-btn:disabled {
		opacity: 0.5;
	}

	.sig-editor {
		min-height: 5.5rem;
		padding: 0.75rem 0.875rem;
		font-size: 0.875rem;
		line-height: 1.55;
		color: var(--color-text);
		outline: none;
		overflow-wrap: anywhere;
	}

	.sig-shell.compact .sig-editor {
		min-height: 4rem;
		padding: 0.5rem 0.75rem;
		font-size: 0.8125rem;
	}

	.sig-editor:empty::before {
		content: attr(data-placeholder);
		color: var(--color-muted);
		white-space: pre-line;
		pointer-events: none;
	}

	.sig-editor :global(a) {
		color: var(--color-accent-text);
		text-decoration: underline;
	}

	.sig-editor :global(img) {
		display: inline-block;
		max-width: 100%;
		height: auto;
		margin: 0.25rem 0;
		vertical-align: middle;
		border-radius: 0.25rem;
		cursor: pointer;
	}

	.sig-editor :global(img.sig-img-selected) {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}

	.sig-image-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		padding: 0.375rem 0.625rem;
		background: var(--color-surface);
		box-shadow: inset 0 1px 0 var(--color-line);
	}

	.sig-image-name {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.75rem;
		color: var(--color-text-secondary);
	}

	.sig-image-controls {
		display: flex;
		align-items: center;
		gap: 0.25rem;
	}

	.sig-size-btn {
		padding: 0.1875rem 0.5rem;
		border-radius: 0.375rem;
		font-size: 0.75rem;
		color: var(--color-text-secondary);
		transition: background 0.15s, color 0.15s;
	}

	.sig-size-btn:hover:not(:disabled) {
		color: var(--color-text);
		background: var(--color-surface-muted);
	}

	.sig-size-btn.active {
		color: var(--color-on-accent);
		background: var(--color-accent);
		font-weight: 500;
	}

	.sig-remove-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.625rem;
		height: 1.625rem;
		margin-left: 0.125rem;
		border-radius: 0.375rem;
		color: var(--color-muted);
		transition: background 0.15s, color 0.15s;
	}

	.sig-remove-btn:hover:not(:disabled) {
		color: var(--color-danger);
		background: var(--color-surface-muted);
	}

	.sig-error {
		margin-top: 0.375rem;
		font-size: 0.75rem;
		color: var(--color-danger);
	}
</style>
