import { SkillInvocationMessageComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Container,
	isViewportTUI,
	ScrollView,
	Spacer,
	type TUI,
	type TuiMouseEvent,
	VStack,
} from "@earendil-works/pi-tui";

export interface PromptAnchor {
	readonly row: number;
	readonly text: string;
	readonly timestamp?: string;
	readonly id?: string;
}

interface Rect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface TranscriptSnapshot {
	readonly view: object;
	readonly top: number;
	readonly following: boolean;
	readonly rect: Rect;
	readonly prompts: readonly PromptAnchor[];
}

export interface TranscriptAdapter {
	snapshot(): TranscriptSnapshot | undefined;
	isMounted(): boolean;
	hasFocusedOverlay(): boolean;
	recordPrompt(timestamp: string): void;
	requestPaint(): void;
	jump(prompt: PromptAnchor): void;
	dispose(): void;
}

// Pi 1.8 fullscreen layout and render-cache internals. The extension TUI is a
// forwarding proxy, so use its guarded methods rather than capturing a renderer.
interface FullscreenTUI extends TUI {
	setLayoutRoot(component: Component | undefined): void;
	getMountedRoots(): readonly Component[];
	requestViewRender(): void;
	isOverlayFocused(): boolean;
	readonly currentLayout?: LayoutFrame;
}

interface LayoutBox {
	readonly component: Component;
	readonly rect: Rect;
	readonly clip: Rect;
	readonly children: readonly LayoutBox[];
	readonly scrollView?: ScrollView;
	readonly scrollContentLines?: readonly string[];
}

interface LayoutFrame {
	readonly root: LayoutBox;
	readonly primaryScrollView?: ScrollView;
}

interface ChildLines {
	readonly width: number;
	readonly children: readonly Component[];
	readonly parts: readonly (readonly string[])[];
	readonly lines: readonly string[];
}

interface MessageMetadata {
	readonly id?: string;
	readonly timestamp?: string;
}

interface PromptIndex {
	readonly lines: readonly string[];
	readonly width: number;
	readonly sources: Map<Container, ChildLines>;
	readonly prompts: PromptAnchor[];
	readonly byKey: Map<string | Component, PromptAnchor>;
}

interface LiveMetadata {
	readonly keys: WeakMap<PromptAnchor, Component>;
	readonly timestamps: WeakMap<Component, string>;
}

function hasFullscreenLayout(tui: TUI): tui is FullscreenTUI {
	return tui.mode === "fullscreen" && isViewportTUI(tui)
		&& typeof tui.setLayoutRoot === "function"
		&& "currentLayout" in tui
		&& "getMountedRoots" in tui && typeof tui.getMountedRoots === "function"
		&& "requestViewRender" in tui && typeof tui.requestViewRender === "function"
		&& "isOverlayFocused" in tui && typeof tui.isOverlayFocused === "function";
}

function findScrollBox(box: LayoutBox, view: ScrollView): LayoutBox | undefined {
	if (box.scrollView === view) return box;
	for (const child of box.children) {
		const match = findScrollBox(child, view);
		if (match) return match;
	}
	return undefined;
}

function isPlainContainer(component: Component): component is Container {
	return component instanceof Container && Object.getPrototypeOf(component) === Container.prototype;
}

function readChildLines(container: Container, width: number): ChildLines | undefined {
	// This private Pi 1.8 field holds the parts of the already-rendered concatenation.
	const { childLines: cache } = container as unknown as { readonly childLines?: ChildLines };
	if (cache?.width === width && Array.isArray(cache.lines) && Array.isArray(cache.children)
		&& Array.isArray(cache.parts) && cache.children.length === cache.parts.length) return cache;
	return undefined;
}

function readMetadata(component: Component): MessageMetadata {
	const messageId = "messageId" in component ? component.messageId : undefined;
	const timestamp = "timestamp" in component ? component.timestamp : undefined;
	return {
		...(typeof messageId === "string" ? { id: messageId } : {}),
		...(typeof timestamp === "string" ? { timestamp } : {}),
	};
}

function userText(component: UserMessageComponent): string | undefined {
	const native: object = component;
	return "text" in native && typeof native.text === "string" ? native.text : undefined;
}

function readSkill(component: SkillInvocationMessageComponent): { name: string; args?: string } | undefined {
	const native: object = component;
	const block = "skillBlock" in native ? native.skillBlock : undefined;
	if (typeof block !== "object" || block === null || !("name" in block) || typeof block.name !== "string") {
		return undefined;
	}
	return "userMessage" in block && typeof block.userMessage === "string"
		? { name: block.name, args: block.userMessage }
		: { name: block.name };
}

function matchesSkillArgument(
	args: string | undefined,
	spacer: Component | undefined,
	user: Component | undefined,
	id: string | undefined,
): boolean {
	return args !== undefined && spacer instanceof Spacer && user instanceof UserMessageComponent
		&& userText(user) === args && readMetadata(user).id === id;
}

function lastNativePrompt(container: Container): SkillInvocationMessageComponent | UserMessageComponent | undefined {
	const children = container.children;
	const last = children.at(-1);
	if (!last) return undefined;
	if (last instanceof SkillInvocationMessageComponent) return last;
	if (last instanceof UserMessageComponent) {
		const skill = children.at(-3);
		if (skill instanceof SkillInvocationMessageComponent
			&& matchesSkillArgument(readSkill(skill)?.args, children.at(-2), last, readMetadata(skill).id)) {
			return skill;
		}
		return last;
	}
	return isPlainContainer(last) ? lastNativePrompt(last) : undefined;
}

function hasCurrentSources(index: PromptIndex): boolean {
	for (const [source, output] of index.sources) {
		if (readChildLines(source, index.width) !== output) return false;
	}
	return true;
}

function collectPrompts(
	container: Container,
	output: ChildLines,
	row: number,
	index: PromptIndex,
	live: LiveMetadata,
): void {
	index.sources.set(container, output);
	for (let i = 0; i < output.children.length; i++) {
		const component = output.children[i]!;
		const start = row;
		const height = output.parts[i]!.length;
		row += height;
		if (height === 0) continue;

		let text: string | undefined;
		let metadata: MessageMetadata | undefined;
		if (component instanceof UserMessageComponent) {
			text = userText(component);
		} else if (component instanceof SkillInvocationMessageComponent) {
			const skill = readSkill(component);
			if (!skill) continue;
			text = `/skill:${skill.name}`;
			if (skill.args) {
				text += ` ${skill.args}`;
				metadata = readMetadata(component);
				// Pi renders one invocation as a skill block, a spacer, and its user arguments.
				if (matchesSkillArgument(skill.args, output.children[i + 1], output.children[i + 2], metadata.id)) {
					row += output.parts[i + 1]!.length + output.parts[i + 2]!.length;
					i += 2;
				}
			}
		} else if (isPlainContainer(component)) {
			const child = readChildLines(component, output.width);
			if (child?.lines.length === height) collectPrompts(component, child, start, index, live);
		}

		if (!text) continue;
		const { id, timestamp = live.timestamps.get(component) } = metadata ?? readMetadata(component);
		const prompt = {
			row: start,
			text,
			...(id === undefined ? {} : { id }),
			...(timestamp === undefined ? {} : { timestamp }),
		};
		index.prompts.push(prompt);
		index.byKey.set(id ?? component, prompt);
		if (id === undefined) live.keys.set(prompt, component);
	}
}

export function mountTranscript(
	tui: TUI,
	onFrame: () => void,
	onPointer: (event: TuiMouseEvent) => void,
): TranscriptAdapter | undefined {
	if (!hasFullscreenLayout(tui)) return undefined;
	const host = tui;
	const roots = host.getMountedRoots();
	const original = roots[0];
	if (roots === host.children || roots.length !== 1 || !(original instanceof VStack)) return undefined;

	const transcript = original.children.find(
		(component): component is ScrollView => component instanceof ScrollView && component.primary,
	);
	const document = transcript?.children[0];
	const mountedDocument = document && isPlainContainer(document) ? document : undefined;
	const promptOnMount = mountedDocument && lastNativePrompt(mountedDocument);
	const live: LiveMetadata = { keys: new WeakMap(), timestamps: new WeakMap() };
	let index: PromptIndex | undefined;
	let snapshot: (TranscriptSnapshot & { readonly view: ScrollView }) | undefined;
	let pending: { view: ScrollView; key: string | Component } | undefined;
	let disposed = false;
	let queued = false;

	function isMounted(): boolean {
		return !disposed && host.mode === "fullscreen" && host.getMountedRoots()[0] === wrapper;
	}

	function readSnapshot(): typeof snapshot {
		const layout = host.currentLayout;
		const view = layout?.primaryScrollView;
		if (layout?.root?.component !== wrapper || !(view instanceof ScrollView)) return undefined;
		const box = findScrollBox(layout.root, view);
		const content = box?.children[0];
		const lines = box?.scrollContentLines;
		if (!box || !content || !Array.isArray(lines) || !isPlainContainer(content.component)) return undefined;
		const document = content.component;
		const width = content.rect.width;
		// A parent Container can reuse its output when a nested chat rebuild has identical
		// rendered text. Check the plain subtree's render-cache identities as well as lines.
		let next = index;
		if (next?.lines !== lines || next.width !== width || !next.sources.has(document) || !hasCurrentSources(next)) {
			const output = readChildLines(document, width);
			if (output?.lines !== lines) return undefined;
			next = { lines, width, sources: new Map(), prompts: [], byKey: new Map() };
			collectPrompts(document, output, 0, next, live);
			index = next;
		}
		return {
			view,
			top: box.clip.y - content.rect.y,
			following: view.isFollowingEnd,
			rect: box.clip,
			prompts: next.prompts,
		};
	}

	function commitFrame(): void {
		queued = false;
		if (!isMounted()) return;
		snapshot = readSnapshot();
		const request = pending;
		pending = undefined;
		if (request && snapshot?.view === request.view) {
			const current = index?.byKey.get(request.key);
			if (current) request.view.scrollTo(current.row, { disableFollow: true });
		}
		onFrame();
	}

	const wrapper = new class extends VStack {
		override render(width: number): string[] {
			return original.render(width);
		}

		override handleMouse(event: TuiMouseEvent): undefined {
			// Children are dispatched by Pi's layout hit path; don't forward or claim here.
			if ((event.type === "move" || event.type === "press") && !disposed) onPointer(event);
			return undefined;
		}
	}([{
		component: original,
		basis: 0,
		grow: 1,
		visible: () => {
			if (!queued && !disposed) {
				queued = true;
				queueMicrotask(commitFrame);
			}
			return true;
		},
	}]);

	host.setLayoutRoot(wrapper);
	return {
		snapshot: () => isMounted() ? snapshot : undefined,
		isMounted,
		hasFocusedOverlay: () => isMounted() && host.isOverlayFocused(),
		requestPaint() {
			if (isMounted()) host.requestViewRender();
		},
		recordPrompt(timestamp) {
			if (!isMounted() || !mountedDocument) return;
			// Pi has appended to the plain chat tree by the public user message_end event,
			// even if the new user component has not been painted yet.
			const component = lastNativePrompt(mountedDocument);
			if (!component || component === promptOnMount || readMetadata(component).id !== undefined
				|| live.timestamps.has(component)) return;
			live.timestamps.set(component, timestamp);
			if (index?.byKey.has(component)) {
				index = undefined;
				host.requestViewRender();
			}
		},
		jump(prompt) {
			const key = prompt.id ?? live.keys.get(prompt);
			if (key === undefined || !snapshot || !isMounted()) return;
			pending = { view: snapshot.view, key };
			host.requestViewRender();
		},
		dispose() {
			const restore = isMounted();
			disposed = true;
			index = undefined;
			snapshot = undefined;
			pending = undefined;
			if (restore) host.setLayoutRoot(original);
		},
	};
}
