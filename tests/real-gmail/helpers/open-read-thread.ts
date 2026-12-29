import type { Page } from "@playwright/test";
import type { useAppStore } from "../../../src/renderer/store";

export async function openReadInboxThread(page: Page): Promise<void> {
  const readThread = await page.evaluateHandle(async () => {
    const store = (window as typeof window & { __ZUSTAND_STORE__: typeof useAppStore })
      .__ZUSTAND_STORE__;
    const knownRead = (labels?: string[]) => !!labels && !labels.includes("UNREAD");
    const { emails, currentAccountId } = store.getState();
    const candidates = new Set<string>();
    for (const email of emails) {
      if (currentAccountId !== null && email.accountId !== currentAccountId) continue;
      if (email.labelIds?.includes("INBOX")) candidates.add(email.threadId);
    }
    for (const email of emails) {
      if (!knownRead(email.labelIds)) candidates.delete(email.threadId);
    }
    const selector = "div[data-thread-id] > button";
    const list = document.querySelector(selector)?.closest<HTMLElement>(".overflow-y-auto");
    if (!list?.clientHeight) throw new Error("Cached inbox list is not visible");
    let button: HTMLButtonElement | undefined;
    const { clientHeight, scrollHeight } = list;
    for (let top = 0; candidates.size && top < scrollHeight; top += clientHeight) {
      const previousTop = list.scrollTop;
      list.scrollTop = top;
      if (list.scrollTop !== previousTop)
        await new Promise((resolve) => list.addEventListener("scroll", resolve, { once: true }));
      button = Array.from(list.querySelectorAll<HTMLButtonElement>(selector)).find((row) => {
        const id = row.parentElement?.dataset.threadId;
        return id !== undefined && candidates.has(id) && row.checkVisibility();
      });
      if (button) break;
    }
    if (!button) throw new Error("Cached inbox requires an already-read thread");
    button.addEventListener(
      "click",
      (event) => {
        const id = button.parentElement?.dataset.threadId;
        const messages = store.getState().emails.filter((email) => email.threadId === id);
        if (!messages.length || !messages.every((email) => knownRead(email.labelIds)))
          event.stopImmediatePropagation();
      },
      { capture: true, once: true },
    );
    return button;
  });
  await readThread.click();
}
