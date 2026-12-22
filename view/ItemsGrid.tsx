import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import { groupedItems } from "../shared/describe.ts";
import { fileName, isAudio, isPhoto, type Item } from "../shared/document.ts";
import { Composer, useMediaUrl } from "./parts.tsx";

export const itemMessage = ({ label, file }: Item, note: string) => `About ${label} (${file}): ${note.trim()}`;

const describeChoice = ({ group, label, file }: Item) => `- ${group ? `${group}: ` : ""}${label} (${file})`;

export function choicesMessage(items: Item[], note: string) {
  const choices = `My choices:\n${items.filter((item) => item.chosen).map(describeChoice).join("\n")}`;
  return note.trim() === "" ? choices : `${choices}\n\n${note.trim()}`;
}

/** Photos in the order the grid shows them, across groups. */
export const orderedPhotos = (items: Item[]) => groupedItems(items).flatMap(({ items: grouped }) => grouped).filter((item) => isPhoto(item.file));

/** The previous or next photo in the grid's order, wrapping around; null when there is no other photo. */
export function adjacentPhoto(items: Item[], file: string, step: -1 | 1): Item | null {
  const photos = orderedPhotos(items);
  if (photos.length < 2) return null;
  const index = photos.findIndex((item) => item.file === file);
  return index < 0 ? null : photos[(index + step + photos.length) % photos.length]!;
}

/** Only one file plays at a time, so that the user compares them one after another. */
function pauseTheOthers(event: SyntheticEvent<HTMLMediaElement>) {
  for (const element of document.querySelectorAll<HTMLMediaElement>("audio, video")) if (element !== event.currentTarget) element.pause();
}

function Player({
  item,
  onPlay,
  onOpen,
  onUrl,
}: {
  item: Item;
  onPlay: (event: SyntheticEvent<HTMLMediaElement>) => void;
  onOpen: (opener: HTMLElement) => void;
  onUrl: (file: string, url: string) => void;
}) {
  const url = useMediaUrl(item.file, null);
  useEffect(() => {
    if (url && "url" in url) onUrl(item.file, url.url);
  }, [item.file, url, onUrl]);
  if (!url) return <div className="item-media loading" />;
  if ("problem" in url) return <p className="item-media problem">{url.problem}</p>;
  if (isAudio(item.file)) return <audio className="item-media" src={url.url} controls preload="metadata" onPlay={onPlay} />;
  if (isPhoto(item.file)) {
    return (
      <button type="button" className="item-preview" aria-label={`Show ${item.label} larger`} title="Show larger" onClick={(event) => onOpen(event.currentTarget)}>
        <img className="item-media" src={url.url} alt={item.label} />
      </button>
    );
  }
  return <video className="item-media" src={url.url} controls preload="metadata" playsInline onPlay={onPlay} />;
}

/** Chooses the file in its group, in place of the one chosen there, or takes the choice back. */
function ChooseButton({ item }: { item: Item }) {
  const where = item.group ? ` for ${item.group}` : "";
  return (
    <button
      type="button"
      className={item.chosen ? "choose on" : "choose"}
      aria-pressed={item.chosen}
      aria-label={`Choose ${item.label}${where}`}
      title={item.chosen ? "Take the choice back" : `Choose it${where}`}
      onClick={() => window.mirador.apply({ op: "choose", file: item.file, chosen: !item.chosen })}
    >
      {item.chosen ? "✓ Chosen" : "Choose"}
    </button>
  );
}

/** A photo shown large over the grid, with keys and arrows to step through the other photos. */
function Lightbox({
  items,
  item,
  cachedUrl,
  onSelect,
  onClose,
}: {
  items: Item[];
  item: Item;
  cachedUrl?: string;
  onSelect: (next: Item) => void;
  onClose: () => void;
}) {
  const url = useMediaUrl(item.file, null);
  const src = url && "url" in url ? url.url : cachedUrl ?? null;
  const problem = url && "problem" in url ? url.problem : null;
  const dialogRef = useRef<HTMLDivElement>(null);
  const photos = orderedPhotos(items);
  const index = photos.findIndex((candidate) => candidate.file === item.file);
  const previous = adjacentPhoto(items, item.file, -1);
  const next = adjacentPhoto(items, item.file, 1);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowLeft" && previous) {
        event.preventDefault();
        onSelect(previous);
      } else if (event.key === "ArrowRight" && next) {
        event.preventDefault();
        onSelect(next);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previous, next, onSelect, onClose]);

  return (
    <div ref={dialogRef} className="lightbox" role="dialog" aria-modal="true" aria-label={item.label} tabIndex={-1}>
      <div className="lightbox-bar">
        <div className="lightbox-title" aria-live="polite">
          {item.group && <span className="lightbox-group">{item.group}</span>}
          <strong title={item.file}>{item.label}</strong>
          {photos.length > 1 && index >= 0 && (
            <span className="lightbox-count">
              {index + 1} / {photos.length}
            </span>
          )}
        </div>
        <ChooseButton item={item} />
        <button type="button" className="close" aria-label="Close" title="Close (Esc)" onClick={onClose}>
          ×
        </button>
      </div>
      <div className="lightbox-stage" onClick={(event) => event.target === event.currentTarget && onClose()}>
        {previous && (
          <button type="button" className="lightbox-nav prev" aria-label="Previous photo" title="Previous (←)" onClick={() => onSelect(previous)}>
            ‹
          </button>
        )}
        {problem ? <p className="problem">{problem}</p> : src ? <img src={src} alt={item.label} /> : <div className="lightbox-loading" />}
        {next && (
          <button type="button" className="lightbox-nav next" aria-label="Next photo" title="Next (→)" onClick={() => onSelect(next)}>
            ›
          </button>
        )}
      </div>
    </div>
  );
}

/** The files the agent listed, in their groups, each played in place; the one picked, or played last, is what the note is about. */
export function ItemsGrid({ items }: { items: Item[] }) {
  const [picked, setPicked] = useState<Item | null>(null);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const knownUrls = useRef(new Map<string, string>());
  const current = (picked && items.find((item) => item.file === picked.file)) ?? null;
  const opened = (openFile && items.find((item) => item.file === openFile && isPhoto(item.file))) ?? null;
  const rememberUrl = useCallback((file: string, url: string) => {
    knownUrls.current.set(file, url);
  }, []);
  const openPhoto = (item: Item, trigger?: HTMLElement) => {
    if (trigger) opener.current = trigger;
    setPicked(item);
    setOpenFile(item.file);
  };
  const closePhoto = () => setOpenFile(null);
  useEffect(() => {
    if (openFile !== null && !opened) setOpenFile(null);
  }, [openFile, opened]);
  useEffect(() => {
    if (opened !== null) return;
    if (opener.current?.isConnected) opener.current.focus();
    opener.current = null;
  }, [opened]);
  const send = async (note: string) => {
    if (!current) throw new Error("Pick a file first.");
    await window.mirador.prompt(itemMessage(current, note));
    return `Sent to the agent, about ${current.label}.`;
  };
  const sendChoices = async (note: string) => {
    await window.mirador.prompt(choicesMessage(items, note));
    return "Sent your choices to the agent.";
  };
  return (
    <main className="items">
      <div className="items-body" inert={opened !== null}>
        {groupedItems(items).map(({ group, items: grouped }) => (
          <section key={group ?? ""} aria-label={group ?? "Files"}>
            {group && <h2>{group}</h2>}
            <ul className="item-grid">
              {grouped.map((item) => (
                <li key={item.file} className={["item", item === current && "picked", item.chosen && "chosen"].filter(Boolean).join(" ")}>
                  <div className="item-head">
                    <button type="button" className="pick" aria-pressed={item === current} title={item.file} onClick={() => setPicked(item)}>
                      <strong>{item.label}</strong>
                      {item.label !== fileName(item.file) && <span className="item-file">{item.file}</span>}
                    </button>
                    <ChooseButton item={item} />
                  </div>
                  <Player
                    item={item}
                    onUrl={rememberUrl}
                    onOpen={(trigger) => openPhoto(item, trigger)}
                    onPlay={(event) => {
                      pauseTheOthers(event);
                      setPicked(item);
                    }}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
        <Composer
          marked={<span className="hint">{current ? `About ${current.label}` : "Play or pick one to write about it"}</span>}
          send={send}
          ready={current !== null}
          question={current ? `What about ${current.label}` : "A note with your choices"}
          alsoSend={{ label: "Send my choices", enabled: items.some((item) => item.chosen), send: sendChoices }}
        />
      </div>
      {opened && <Lightbox items={items} item={opened} cachedUrl={knownUrls.current.get(opened.file)} onSelect={openPhoto} onClose={closePhoto} />}
    </main>
  );
}
