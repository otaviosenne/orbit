import type { MessageImage, MessageItem, TranscriptItem } from '../../shared/types';
import { element } from '../dom';
import { renderMessage } from '../sheet/transcript/message-bubble';
import type { ImageLookup } from '../sheet/transcript/message-thumbnails';
import { lastMessage } from './last-message';

// Resting on a card this long opens the preview; passing over cards on the way somewhere else does not.
const HOVER_DELAY_MS: number = 250;
// Enough recent items to find the last message behind a run of tool calls.
const RECENT_ITEMS: number = 40;
// Offset from the pointer, so the preview opens beside it without covering what it rests on.
const POINTER_OFFSET_PX: number = 8;
// Kept this far from the window's edges.
const EDGE_PX: number = 10;
const CARD_SELECTOR: string = '.card[data-session]';
const COLOR_PROPERTIES: readonly string[] = ['--chat', '--on-chat'];

// Hovering a board card for a moment shows its chat's last message beside it, in the chat's own bubble colors, the
// same way the thread's chevrons preview the message they lead to. Cards are rebuilt every poll, so the hover is
// tracked by chat, not by element.
export class CardPreview {
  private readonly root: HTMLDivElement = element('div', 'card-preview');
  private hovered: string | null = null;
  // Where the pointer came to rest: wide cards made a preview at the card's edge open far from it.
  private pointerX: number = 0;
  private pointerY: number = 0;
  private timer: number | null = null;
  // Bumped on every change of hover, so a transcript that arrives late is not shown for a card already left.
  private generation: number = 0;
  // A card just clicked shows no preview again until the pointer leaves it: what the click opened is what matters.
  private clickedCard: string | null = null;

  constructor(private readonly board: HTMLElement) {
    this.root.hidden = true;
    document.body.append(this.root);
    board.addEventListener('pointermove', (event: PointerEvent): void => this.track(event));
    // Leaving closes at once, except straight onto the open preview, which can be hovered, scrolled and selected from;
    // leaving the preview closes it too, unless back onto its card.
    board.addEventListener('pointerleave', (event: PointerEvent): void => {
      if (!this.root.contains(event.relatedTarget as Node | null)) this.leave();
    });
    this.root.addEventListener('pointerleave', (event: PointerEvent): void => {
      if (!this.isOwnCard(event.relatedTarget)) this.leave();
    });
    for (const type of ['pointerdown', 'wheel', 'keydown'] as const) {
      document.addEventListener(type, (event: Event): void => {
        if (this.root.contains(event.target as Node)) return;
        if (type === 'pointerdown') this.clickedCard = this.cardSessionOf(event.target);
        this.leave();
      }, true);
    }
  }

  private track(event: PointerEvent): void {
    if (event.pointerType !== 'mouse') return;
    const sessionId: string | null = this.cardSessionOf(event.target);
    if (sessionId !== this.clickedCard) this.clickedCard = null;
    if (sessionId === null || sessionId === this.clickedCard) return this.leave();
    // Once open, the preview stays while the pointer wanders over the same card.
    if (sessionId === this.hovered && !this.root.hidden) return;
    // Until then any movement restarts the wait: the preview is for a pointer that has come to rest.
    this.hovered = sessionId;
    this.pointerX = event.clientX;
    this.pointerY = event.clientY;
    this.hide();
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout((): void => void this.show(sessionId), HOVER_DELAY_MS);
  }

  private cardSessionOf(target: EventTarget | null): string | null {
    const card: HTMLElement | null = target instanceof Element ? target.closest<HTMLElement>(CARD_SELECTOR) : null;
    return card?.dataset['session'] ?? null;
  }

  private isOwnCard(target: EventTarget | null): boolean {
    const card: HTMLElement | null = target instanceof HTMLElement ? target.closest<HTMLElement>(CARD_SELECTOR) : null;
    return card !== null && card.dataset['session'] === this.hovered;
  }

  private leave(): void {
    this.hovered = null;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    this.hide();
  }

  private hide(): void {
    this.generation += 1;
    this.root.hidden = true;
    this.root.replaceChildren();
  }

  private async show(sessionId: string): Promise<void> {
    const generation: number = this.generation;
    const items: TranscriptItem[] = await window.radar.getTranscript(sessionId, RECENT_ITEMS).catch((): TranscriptItem[] => []);
    const message: MessageItem | null = lastMessage(items);
    const card: HTMLElement | null = this.board.querySelector<HTMLElement>(`${CARD_SELECTOR}[data-session="${CSS.escape(sessionId)}"]`);
    if (message === null || card === null || generation !== this.generation || this.hovered !== sessionId) return;
    // Fetched before the bubble is shown, so it opens with its pictures and is placed at its final size.
    const images: ImageLookup = await imagesOf(sessionId, message.images);
    if (generation !== this.generation || this.hovered !== sessionId) return;
    // The card is only read for its colors; the preview opens at the pointer.
    for (const property of COLOR_PROPERTIES) this.root.style.setProperty(property, card.style.getPropertyValue(property));
    this.root.replaceChildren(renderMessage(message, images));
    this.root.hidden = false;
    this.place();
  }

  // Below and right of the pointer, flipped to the other side where the window runs out.
  private place(): void {
    const preview: DOMRect = this.root.getBoundingClientRect();
    const right: number = this.pointerX + POINTER_OFFSET_PX;
    const below: number = this.pointerY + POINTER_OFFSET_PX;
    const left: number = right + preview.width <= window.innerWidth - EDGE_PX ? right : this.pointerX - POINTER_OFFSET_PX - preview.width;
    // A tall message slides up until it fits, rather than leaving the window; one taller than the window starts at its top.
    const top: number = Math.min(below, window.innerHeight - EDGE_PX - preview.height);
    this.root.style.left = `${Math.max(EDGE_PX, left)}px`;
    this.root.style.top = `${Math.max(EDGE_PX, top)}px`;
  }
}

// The message's pictures by key; one that cannot be read stays an empty thumbnail, as in the thread.
async function imagesOf(sessionId: string, images: readonly MessageImage[]): Promise<ImageLookup> {
  const sources: Map<string, string | null> = new Map(await Promise.all(images.map(async (image: MessageImage): Promise<[string, string | null]> =>
    [image.key, await window.radar.getImage(sessionId, image.key).catch((): null => null)])));
  return (key: string): string | undefined => sources.get(key) ?? undefined;
}
