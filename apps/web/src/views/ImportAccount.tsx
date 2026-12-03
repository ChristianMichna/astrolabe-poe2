import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Callout } from "@astrolabe/ui";
import {
  getDesktopBridge,
  type DesktopBridge,
  type PoeAccountStatus,
  type PoeCharacter,
  type PoeGear,
} from "../desktop/bridge";

/*
 * The player's current gear from their own Path of Exile account (F-29). The cookie is typed here
 * once and handed to the desktop app, which keeps it encrypted and never gives it back: this page
 * only learns whether one is stored. Everything shown is what pathofexile.com answered, as text;
 * nothing is estimated. Failures are shown with their reason.
 */

const SLOT_NAMES: Readonly<Record<string, string>> = {
  Weapon: "Main hand",
  Weapon2: "Main hand (swap)",
  Offhand: "Off hand",
  Offhand2: "Off hand (swap)",
  Helm: "Helmet",
  BodyArmour: "Body armour",
  Gloves: "Gloves",
  Boots: "Boots",
  Amulet: "Amulet",
  Ring: "Left ring",
  Ring2: "Right ring",
  Belt: "Belt",
};

/** The reason of a rejected desktop call, without Electron's "Error invoking remote method" prefix. */
export function reasonOf(error: unknown): string {
  const text = error instanceof Error ? error.message : "";
  const cut = text
    .replace(/^Error invoking remote method '[^']*': /, "")
    .replace(/^\w*Error: /, "");
  return cut === "" ? "The request failed." : cut;
}

type Load<T> =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly value: T };

export function ImportAccount() {
  const bridge = getDesktopBridge();
  if (bridge === undefined) return null;
  return <AccountPanel bridge={bridge} />;
}

function AccountPanel({ bridge }: { bridge: DesktopBridge }) {
  const [account, setAccount] = useState<Load<PoeAccountStatus>>({ status: "loading" });
  useEffect(() => {
    let active = true;
    bridge.poeAccountStatus().then(
      (value) => active && setAccount({ status: "ready", value }),
      (error: unknown) => active && setAccount({ status: "error", message: reasonOf(error) }),
    );
    return () => {
      active = false;
    };
  }, [bridge]);

  if (account.status === "loading" || account.status === "idle") return null;
  if (account.status === "error") {
    return (
      <section className="import-result" aria-label="Your Path of Exile account">
        <Callout tone="danger" title="Your Path of Exile account">
          {account.message}
        </Callout>
      </section>
    );
  }
  const status = account.value;
  if (!status.enabled) return null;
  const setAccount2 = setAccountReady(setAccount);
  return (
    <section className="import-result" aria-label="Your Path of Exile account">
      <h2 className="catalog__label">Your current gear</h2>
      {status.storeProblem === undefined ? null : (
        <DamagedStore bridge={bridge} problem={status.storeProblem} onChange={setAccount2} />
      )}
      {status.configured ? (
        <Characters bridge={bridge} status={status} onChange={setAccount2} />
      ) : (
        <SetupForm bridge={bridge} status={status} onChange={setAccount2} />
      )}
    </section>
  );
}

function DamagedStore({
  bridge,
  problem,
  onChange,
}: {
  bridge: DesktopBridge;
  problem: string;
  onChange: (status: PoeAccountStatus) => void;
}) {
  const [error, setError] = useState<string | undefined>();
  return (
    <Callout live tone="danger" title="The stored account cannot be used">
      {problem}{" "}
      <Button
        onClick={() =>
          bridge.poeAccountClear().then(onChange, (e: unknown) => setError(reasonOf(e)))
        }
      >
        Delete stored account
      </Button>
      {error === undefined ? null : <p>{error}</p>}
    </Callout>
  );
}

function setAccountReady(set: (load: Load<PoeAccountStatus>) => void) {
  return (value: PoeAccountStatus) => set({ status: "ready", value });
}

function SetupForm({
  bridge,
  status,
  onChange,
}: {
  bridge: DesktopBridge;
  status: PoeAccountStatus;
  onChange: (status: PoeAccountStatus) => void;
}) {
  const [accountName, setAccountName] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(undefined);
    bridge.poeAccountSave({ accountName: accountName.trim(), sessionId: sessionId.trim() }).then(
      (next) => {
        // The cookie is dropped from this page as soon as it is handed over.
        setSessionId("");
        setSaving(false);
        onChange(next);
      },
      (e: unknown) => {
        // The cookie does not stay in the page after a failed try either.
        setSessionId("");
        setSaving(false);
        setError(reasonOf(e));
      },
    );
  };
  if (!status.encryptionAvailable) {
    return (
      <Callout tone="warning" title="Not available on this computer">
        This computer cannot encrypt secrets for the app, so the session cookie cannot be stored
        safely. The import stays off.
      </Callout>
    );
  }
  return (
    <form className="import-form" onSubmit={submit}>
      <Callout tone="warning" title="About the session cookie">
        Path of Exile&apos;s makers advise against giving this cookie to tools: it gives almost full
        access to your account. Astrolabe keeps it encrypted on this computer only, sends it only to
        pathofexile.com, never shows or logs it and never gives it to Claude. You can delete it here
        at any time. If you are not comfortable with this, paste a Path of Building code above
        instead.
      </Callout>
      <label className="catalog__label" htmlFor="poe-account-name">
        Account name
      </label>
      <input
        id="poe-account-name"
        value={accountName}
        placeholder="Name#1234"
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => setAccountName(e.target.value)}
      />
      <label className="catalog__label" htmlFor="poe-session-id">
        POESESSID cookie (from your browser, while logged in at pathofexile.com)
      </label>
      <input
        id="poe-session-id"
        type="password"
        value={sessionId}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => setSessionId(e.target.value)}
      />
      {error === undefined ? null : (
        <Callout live tone="danger" title="Not saved">
          {error}
        </Callout>
      )}
      <div>
        <Button
          type="submit"
          disabled={accountName.trim() === "" || sessionId.trim() === "" || saving}
        >
          {saving ? "Saving …" : "Save"}
        </Button>
      </div>
    </form>
  );
}

function Characters({
  bridge,
  status,
  onChange,
}: {
  bridge: DesktopBridge;
  status: PoeAccountStatus;
  onChange: (status: PoeAccountStatus) => void;
}) {
  const [characters, setCharacters] = useState<Load<PoeCharacter[]>>({ status: "idle" });
  const [gear, setGear] = useState<Load<PoeGear>>({ status: "idle" });
  const [removeError, setRemoveError] = useState<string | undefined>();
  // Only the newest request of each kind may set its answer.
  const latest = useRef({ characters: 0, gear: 0 });

  const loadCharacters = () => {
    const mine = ++latest.current.characters;
    latest.current.gear++;
    setCharacters({ status: "loading" });
    setGear({ status: "idle" });
    bridge.poeAccountCharacters().then(
      (value) => mine === latest.current.characters && setCharacters({ status: "ready", value }),
      (e: unknown) =>
        mine === latest.current.characters &&
        setCharacters({ status: "error", message: reasonOf(e) }),
    );
  };
  const loadGear = (name: string) => {
    const mine = ++latest.current.gear;
    setGear({ status: "loading" });
    bridge.poeAccountGear(name).then(
      (value) => mine === latest.current.gear && setGear({ status: "ready", value }),
      (e: unknown) =>
        mine === latest.current.gear && setGear({ status: "error", message: reasonOf(e) }),
    );
  };
  const remove = () => {
    bridge.poeAccountClear().then(onChange, (e: unknown) => setRemoveError(reasonOf(e)));
  };

  return (
    <>
      <p className="catalog__note">
        Account {status.accountName}. The cookie is stored encrypted on this computer.
      </p>
      <div className="import-account__actions">
        <Button onClick={loadCharacters} disabled={characters.status === "loading"}>
          {characters.status === "loading" ? "Loading …" : "Load my characters"}
        </Button>{" "}
        <Button onClick={remove}>Delete cookie</Button>
      </div>
      {removeError === undefined ? null : (
        <Callout live tone="danger" title="The cookie was not deleted">
          {removeError}
        </Callout>
      )}
      {characters.status === "error" ? (
        <Callout live tone="danger" title="Characters could not be loaded">
          {characters.message}
        </Callout>
      ) : null}
      {characters.status === "ready" ? (
        <CharacterPicker characters={characters.value} onPick={loadGear} />
      ) : null}
      {gear.status === "loading" ? <p role="status">Loading the gear …</p> : null}
      {gear.status === "error" ? (
        <Callout live tone="danger" title="The gear could not be loaded">
          {gear.message}
        </Callout>
      ) : null}
      {gear.status === "ready" ? <GearList gear={gear.value} /> : null}
    </>
  );
}

function GearList({ gear }: { gear: PoeGear }) {
  if (gear.items.length === 0) {
    return <p className="catalog__note">pathofexile.com lists no items for {gear.character}.</p>;
  }
  return (
    <div aria-label={`Gear of ${gear.character}`}>
      <p className="catalog__note">
        Items of {gear.character} as pathofexile.com lists them (slots without a known name show
        their id). It is not used for the upgrade review yet.
      </p>
      <ul className="import-result__list">
        {gear.items.map((item, i) => (
          <li key={`${item.slot}:${i}`}>
            <strong>{SLOT_NAMES[item.slot] ?? item.slot}: </strong>
            {item.name === undefined ? item.baseType : `${item.name}, ${item.baseType}`}
            {item.rarity === undefined ? "" : ` (${item.rarity})`}
            {item.unreadKeys === undefined ? null : (
              <em> · not read: {item.unreadKeys.join(", ")}</em>
            )}
            {[...item.implicit, ...item.explicit].length === 0 ? null : (
              <ul>
                {[...item.implicit, ...item.explicit].map((line, j) => (
                  <li key={`${j}:${line}`}>{line}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The character as one short line: class, level, league. */
function characterLine(c: PoeCharacter): string {
  return [c.className, c.level === undefined ? undefined : `level ${String(c.level)}`, c.league]
    .filter((p) => p !== undefined)
    .join(" · ");
}

/**
 * A dense, filterable list for accounts with many characters: text search, league and class
 * filters, highest level first, in a box of fixed height instead of a page-long list.
 */
function CharacterPicker({
  characters,
  onPick,
}: {
  characters: readonly PoeCharacter[];
  onPick: (name: string) => void;
}) {
  const [text, setText] = useState("");
  const [league, setLeague] = useState("");
  const [className, setClassName] = useState("");
  if (characters.length === 0) {
    return <p className="catalog__note">pathofexile.com lists no characters for this account.</p>;
  }
  const options = (pick: (c: PoeCharacter) => string | undefined) =>
    [...new Set(characters.map(pick).filter((v): v is string => v !== undefined))].sort();
  const needle = text.trim().toLowerCase();
  const shown = characters
    .filter(
      (c) =>
        (needle === "" || c.name.toLowerCase().includes(needle)) &&
        (league === "" || c.league === league) &&
        (className === "" || c.className === className),
    )
    .sort((a, b) => (b.level ?? 0) - (a.level ?? 0) || a.name.localeCompare(b.name));
  return (
    <div className="import-account__picker">
      <div className="import-account__filters">
        <input
          type="search"
          aria-label="Search characters"
          placeholder="Search by name"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <select aria-label="League" value={league} onChange={(e) => setLeague(e.target.value)}>
          <option value="">All leagues</option>
          {options((c) => c.league).map((l) => (
            <option key={l}>{l}</option>
          ))}
        </select>
        <select aria-label="Class" value={className} onChange={(e) => setClassName(e.target.value)}>
          <option value="">All classes</option>
          {options((c) => c.className).map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </div>
      <p className="catalog__note" role="status">
        {shown.length} of {characters.length} characters
      </p>
      <ul className="import-account__grid">
        {shown.map((c) => (
          <li key={c.name}>
            <button
              type="button"
              className="import-account__character"
              onClick={() => onPick(c.name)}
            >
              <strong>{c.name}</strong>
              <span>{characterLine(c)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
