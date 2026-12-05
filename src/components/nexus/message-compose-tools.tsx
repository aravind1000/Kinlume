"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";
import { ArrowUpRight, MessageSquarePlus, Search, SmilePlus, Users } from "lucide-react";
import { ResourceDialog } from "./resource-dialog";
import { Avatar } from "./ui";
import type { ConversationSummary } from "./types";
import styles from "./message-compose-tools.module.css";

const emojiOptions = [
  ["😀", "Grinning face", "happy smile"], ["🙂", "Slightly smiling face", "happy smile friendly"],
  ["😊", "Smiling face", "happy thanks blush"], ["😂", "Face with tears of joy", "laugh funny lol"],
  ["🤔", "Thinking face", "idea consider question"], ["😅", "Grinning face with sweat", "relief nervous"],
  ["😍", "Smiling face with heart eyes", "love like"], ["😎", "Smiling face with sunglasses", "cool"],
  ["🥳", "Partying face", "party celebrate congratulations"], ["🤩", "Star-struck face", "amazing wow"],
  ["😮", "Face with open mouth", "surprise wow"], ["😔", "Pensive face", "sad sorry"],
  ["👋", "Waving hand", "hello goodbye hi"], ["👍", "Thumbs up", "yes approve good like"],
  ["👏", "Clapping hands", "applause congratulations good"], ["🙌", "Raising hands", "celebrate success hooray"],
  ["🙏", "Folded hands", "thanks thank you please"], ["🤝", "Handshake", "agreement partnership collaborate"],
  ["💪", "Flexed biceps", "strong encouragement"], ["✌️", "Victory hand", "peace two"],
  ["❤️", "Red heart", "love like care"], ["💙", "Blue heart", "love care"],
  ["💚", "Green heart", "love care"], ["✨", "Sparkles", "shiny magic new"],
  ["🎉", "Party popper", "celebrate congratulations party"], ["🎊", "Confetti ball", "celebrate party"],
  ["🏆", "Trophy", "win award success"], ["🎯", "Direct hit", "goal target focus"],
  ["🚀", "Rocket", "launch startup grow"], ["💡", "Light bulb", "idea innovation think"],
  ["🔥", "Fire", "great hot trending"], ["⭐", "Star", "favorite excellent"],
  ["✅", "Check mark", "done complete yes approved"], ["📌", "Pushpin", "pin remember important"],
  ["👀", "Eyes", "look seen attention"], ["💬", "Speech balloon", "chat talk discuss"],
  ["📅", "Calendar", "meeting schedule date"], ["⏰", "Alarm clock", "time reminder"],
  ["💻", "Laptop", "code computer work technology"], ["📝", "Memo", "notes write document"],
  ["📚", "Books", "learn study read"], ["🔍", "Magnifying glass", "search find research"],
  ["🌱", "Seedling", "grow start sustainability"], ["🌍", "Globe", "world global earth"],
  ["☕", "Hot beverage", "coffee tea break"], ["🎨", "Artist palette", "design art creative"],
  ["🧠", "Brain", "think knowledge smart"], ["🛠️", "Hammer and wrench", "build tools fix"],
] as const;

function EmojiSelection({ onSelect, onClose }: { onSelect: (emoji: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const grid = useRef<HTMLDivElement>(null);
  const search = query.trim().toLocaleLowerCase();
  const options = emojiOptions.filter(([emoji, label, keywords]) => `${emoji} ${label} ${keywords}`.toLocaleLowerCase().includes(search));

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const buttons = Array.from(grid.current?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    // Measure only on interaction: resizing the dialog can change its column count.
    // Keep a stable fallback for environments that do not perform layout.
    const first = buttons[0]?.getBoundingClientRect();
    const nextRow = first && first.width > 0
      ? buttons.findIndex((button) => Math.abs(button.getBoundingClientRect().top - first.top) > 1)
      : -1;
    const columns = first && first.width > 0 ? (nextRow > 0 ? nextRow : buttons.length) : 6;
    const offsets: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns };
    let next = index;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = options.length - 1;
    else if (event.key in offsets) next = Math.max(0, Math.min(options.length - 1, index + (offsets[event.key] ?? 0)));
    else return;
    event.preventDefault();
    buttons[next]?.focus();
  }

  return <ResourceDialog title="Choose an emoji" description="Add a little personality to your message." onClose={onClose}>
    <div className={styles.dialogBody}>
      <label className={styles.search}>
        <Search size={17} aria-hidden="true" />
        <input type="search" aria-label="Search emoji" placeholder="Search emoji, like thanks or celebrate" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <div ref={grid} className={styles.emojiGrid} role="group" aria-label="Emoji choices">
        {options.map(([emoji, label], index) => <button key={emoji} type="button" aria-label={label} title={label} onKeyDown={(event) => moveFocus(event, index)} onClick={() => { onSelect(emoji); onClose(); }}><span aria-hidden="true">{emoji}</span></button>)}
      </div>
      {!options.length ? <p className={styles.empty} role="status">No emoji found. Try a word like “hello” or “thanks”.</p> : <p className={styles.keyboardHint}>Use the arrow keys to explore, or search by name.</p>}
    </div>
  </ResourceDialog>;
}

export function EmojiPicker({ onSelect, disabled = false }: { onSelect: (emoji: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={`icon-button ${styles.emojiTrigger}`} aria-label="Insert emoji" title="Insert emoji" aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => setOpen(true)}><SmilePlus size={18} aria-hidden="true" /></button>
    {open && !disabled ? <EmojiSelection onSelect={onSelect} onClose={() => setOpen(false)} /> : null}
  </>;
}

type NewConversationDialogProps = {
  open: boolean;
  onClose: () => void;
  onSelect: (conversationId: string) => void;
  conversations: ConversationSummary[];
};

function ConversationSelection({ onClose, onSelect, conversations }: Omit<NewConversationDialogProps, "open">) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLocaleLowerCase();
  // Only the supplied, server-authorized conversations can be opened here.
  // Anonymous sessions stay in their dedicated safety-aware inbox workflow.
  const available = conversations.filter((conversation) => conversation.kind !== "ANONYMOUS" && !conversation.anonymous && !conversation.anonymousOrigin && !conversation.identityHidden && conversation.status !== "ENDED");
  const results = available.filter((conversation) => `${conversation.name} ${conversation.headline ?? ""}`.toLocaleLowerCase().includes(search));

  return <ResourceDialog title="New message" description="Choose a connection or group you can already message." onClose={onClose}>
    <div className={styles.dialogBody}>
      <label className={styles.search}>
        <Search size={17} aria-hidden="true" />
        <input type="search" aria-label="Search message recipients" placeholder="Search by name or headline" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      {results.length ? <ul className={styles.recipients} aria-label="Available message recipients">
        {results.map((conversation) => <li key={conversation.id}><button type="button" className={styles.recipient} onClick={() => { onSelect(conversation.id); onClose(); }}>
          <Avatar initials={conversation.initials} name={conversation.name} accent={conversation.accent} src={conversation.avatarUrl ?? undefined} />
          <span className={styles.recipientText}><strong>{conversation.name}</strong><span>{conversation.headline || (conversation.kind === "GROUP" ? "Group conversation" : "Your connection")}</span></span>
          {conversation.kind === "GROUP" ? <Users size={16} aria-label="Group" /> : <MessageSquarePlus size={17} aria-hidden="true" />}
        </button></li>)}
      </ul> : <div className={styles.empty} role="status"><MessageSquarePlus size={27} aria-hidden="true" /><strong>{available.length ? "No matching connections" : "Your conversations start with a connection"}</strong><p>{available.length ? "Try another name or headline." : "Once your connection request is accepted, you can message each other here."}</p></div>}
      <div className={styles.connectionHelp}><span>Looking to connect with someone new?</span><Link href="/connections" onClick={onClose}>Manage connections <ArrowUpRight size={15} aria-hidden="true" /></Link></div>
    </div>
  </ResourceDialog>;
}

export function NewConversationDialog({ open, ...props }: NewConversationDialogProps) {
  return open ? <ConversationSelection {...props} /> : null;
}
