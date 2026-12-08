import {
	type ParsedSkillBlock,
	parseSkillBlock,
	SkillInvocationMessageComponent,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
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
	readonly selectedPrompt?: PromptAnchor;
	readonly jump?: { readonly startedAt: number; readonly progress: number };
}

export interface TranscriptAdapter {
	snapshot(): TranscriptSnapshot | undefined;
	isMounted(): boolean;
	hasFocusedOverlay(): boolean;
	requestPaint(): void;
	jump(prompt: PromptAnchor): void;
	dispose(): void;
}

const liveMetadata = Symbol();

export interface LivePromptTracker {
	begin(text: string, timestamp: string): void;
	end(): void;
	readonly [liveMetadata]: LiveMetadata;
}

const emptyPrompts: readonly PromptAnchor[] = [];
const jumpDuration = 180;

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
	onTimestamp?: (component: Component) => void;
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

function isPlainContainer(component: Component | undefined): component is Container {
	return component instanceof Container && Object.getPrototypeOf(component) === Container.prototype;
}

interface TranscriptDocument extends Container {
	readonly children: [Component, Component, Container, ...Component[]];
}

function isTranscriptDocument(document: Component | undefined): document is TranscriptDocument {
	// Pi mounts the same document (header, resources, chat) in both renderers.
	return isPlainContainer(document) && isPlainContainer(document.children[2]);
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

function readSkill(component: SkillInvocationMessageComponent): ParsedSkillBlock | undefined {
	const native: object = component;
	const block = "skillBlock" in native ? native.skillBlock : undefined;
	if (typeof block !== "object" || block === null || !("name" in block) || typeof block.name !== "string"
		|| !("location" in block) || typeof block.location !== "string"
		|| !("content" in block) || typeof block.content !== "string"
		|| ("userMessage" in block && block.userMessage !== undefined && typeof block.userMessage !== "string")) {
		return undefined;
	}
	return block as ParsedSkillBlock;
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

export function createLivePromptTracker(tui: TUI): LivePromptTracker {
	const live: LiveMetadata = { keys: new WeakMap(), timestamps: new WeakMap() };
	let pending: {
		children: readonly Component[];
		start: number;
		previous: Component | undefined;
		text: string;
		timestamp: string;
	} | undefined;

	function getChatChildren(): readonly Component[] | undefined {
		const document = tui.children[0];
		return isTranscriptDocument(document) ? document.children[2].children : undefined;
	}

	return {
		[liveMetadata]: live,
		begin(text, timestamp) {
			const children = text ? getChatChildren() : undefined;
			pending = children
				? { children, start: children.length, previous: children.at(-1), text, timestamp }
				: undefined;
		},
		end() {
			const boundary = pending;
			pending = undefined;
			if (!boundary) return;
			const { children, start, previous, text, timestamp } = boundary;
			if (getChatChildren() !== children || (start > 0 && children[start - 1] !== previous)) return;

			// Pi appends the user component after extension message_start handlers.
			// Earlier message_end handlers can append non-user output after it.
			for (let i = start; i < children.length; i++) {
				const component = children[i]!;
				if (!(component instanceof UserMessageComponent || component instanceof SkillInvocationMessageComponent)) continue;
				if (readMetadata(component).id !== undefined || live.timestamps.has(component)) return;
				const expected = parseSkillBlock(text);
				if (component instanceof UserMessageComponent) {
					if (expected || userText(component) !== text) return;
				} else {
					const actual = readSkill(component);
					if (!expected || !actual || expected.name !== actual.name || expected.location !== actual.location
						|| expected.content !== actual.content || expected.userMessage !== actual.userMessage
						|| (expected.userMessage && !matchesSkillArgument(expected.userMessage, children[i + 1], children[i + 2], undefined))) {
						return;
					}
				}
				live.timestamps.set(component, timestamp);
				live.onTimestamp?.(component);
				return;
			}
		},
	};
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
			if (skill.userMessage) {
				text += ` ${skill.userMessage}`;
				metadata = readMetadata(component);
				// Pi renders one invocation as a skill block, a spacer, and its user arguments.
				if (matchesSkillArgument(skill.userMessage, output.children[i + 1], output.children[i + 2], metadata.id)) {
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
	tracker: LivePromptTracker,
	options: { readonly reducedMotion: boolean },
): TranscriptAdapter | undefined {
	if (!hasFullscreenLayout(tui)) return undefined;
	const host = tui;
	const roots = host.getMountedRoots();
	const original = roots[0];
	if (roots === host.children || roots.length !== 1 || !(original instanceof VStack)) return undefined;

	const transcript = original.children.find(
		(component): component is ScrollView => component instanceof ScrollView && component.primary,
	);
	const document = host.children[0];
	if (!transcript || transcript.children[0] !== document || !isTranscriptDocument(document)) return undefined;
	const live = tracker[liveMetadata];
	let index: PromptIndex | undefined;
	let snapshot: (TranscriptSnapshot & { readonly view: ScrollView; readonly maxTop: number }) | undefined;
	let pending: { view: ScrollView; key: string | Component } | undefined;
	let selection: {
		top: number;
		key: string | Component;
		motion?: { readonly from: number; readonly startedAt: number; progress: number };
	} | undefined;
	let disposed = false;
	let queued = false;

	function isMounted(): boolean {
		return !disposed && host.mode === "fullscreen" && host.getMountedRoots()[0] === wrapper;
	}

	const readSnapshot = (jumpView: ScrollView | undefined): typeof snapshot => {
		const layout = host.currentLayout;
		const view = transcript;
		if (layout?.root?.component !== wrapper || layout.primaryScrollView !== view) return undefined;
		const box = findScrollBox(layout.root, view);
		const content = box?.children[0];
		const lines = box?.scrollContentLines;
		if (!box || !content || content.component !== document || !Array.isArray(lines)) return undefined;
		const following = view.isFollowingEnd;
		let prompts = emptyPrompts;
		if (!following || jumpView === view) {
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
			if (!following) prompts = next.prompts;
		}
		const top = box.clip.y - content.rect.y;
		if (selection && (following || selection.top !== top)) selection = undefined;
		const selectedPrompt = selection && index?.byKey.get(selection.key);
		if (!selectedPrompt) selection = undefined;
		const motion = selection?.motion;
		return {
			view,
			top,
			following,
			rect: box.clip,
			prompts,
			maxTop: Math.max(0, lines.length - view.viewportHeight),
			...(selectedPrompt && { selectedPrompt }),
			...(motion && { jump: { startedAt: motion.startedAt, progress: motion.progress } }),
		};
	};

	function commitFrame(): void {
		queued = false;
		if (!isMounted()) return;
		const request = pending;
		pending = undefined;
		snapshot = readSnapshot(request?.view);
		const current = request && snapshot?.view === request.view ? index?.byKey.get(request.key) : undefined;
		if (request && current) {
			const start = request.view.scrollTop;
			request.view.scrollTo(options.reducedMotion ? current.row : start, { disableFollow: true });
			selection = { top: request.view.scrollTop, key: request.key };
			if (!options.reducedMotion) selection.motion = { from: start, startedAt: performance.now(), progress: 0 };
			host.requestViewRender();
		} else if (snapshot?.selectedPrompt && selection?.motion) {
			const { from, startedAt } = selection.motion;
			const elapsed = Math.min(1, (performance.now() - startedAt) / jumpDuration);
			const progress = elapsed * elapsed * (3 - 2 * elapsed);
			const destination = Math.min(snapshot.maxTop, snapshot.selectedPrompt.row);
			snapshot.view.scrollTo(Math.round(from + (destination - from) * progress), { disableFollow: true });
			selection.top = snapshot.view.scrollTop;
			if (elapsed === 1) selection.motion = undefined;
			else selection.motion.progress = progress;
			// Keep rendering even when two animation steps round to the same terminal row.
			host.requestViewRender();
		}
		if (!snapshot || snapshot.following) index = undefined;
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

	function invalidateTimestamp(component: Component): void {
		if (index?.byKey.has(component)) {
			index = undefined;
			if (isMounted()) host.requestViewRender();
		}
	}

	host.setLayoutRoot(wrapper);
	live.onTimestamp = invalidateTimestamp;
	return {
		snapshot: () => isMounted() ? snapshot : undefined,
		isMounted,
		hasFocusedOverlay: () => isMounted() && host.isOverlayFocused(),
		requestPaint() {
			if (isMounted()) host.requestViewRender();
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
			if (live.onTimestamp === invalidateTimestamp) live.onTimestamp = undefined;
			if (restore) host.setLayoutRoot(original);
		},
	};
}
