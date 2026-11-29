import * as vscode from "vscode";
import WebSocket from "ws";
import { classify, fetchJson, NetError } from "./net.ts";
import {
  ClientMessage,
  CreateRoomResponse,
  EMPTY_LESSON,
  EMPTY_SESSION,
  applyGameMessage,
  parseServerMessage,
  type GameSnapshot,
  type HostToUi,
  type LessonStatus,
  type ServerMessage,
  type SessionSnapshot,
  watchToken,
  watchUrl,
} from "@codearena/shared";

/** Что сохраняется между перезапусками VS Code: вернуться в ту же комнату. */
interface Saved {
  role: "student" | "teacher";
  code: string;
  token: string;
  name?: string;
  at: number;
}

const SAVED_KEY = "codearena.session";
const NAME_KEY = "codearena.name";
/** Через сколько сохранённая сессия считается устаревшей (комната живёт 6 ч без активности). */
const SAVED_TTL = 6 * 60 * 60 * 1000;

type Listener = (msg: HostToUi) => void;

/**
 * Сессия: одно соединение с комнатой. Переподключается сама,
 * сохраняет токен, раздаёт снимок состояния всем webview.
 */
/** Что ученик досылает после обрыва. Команды учителя не копим — их поздний повтор опасен. */
const QUEUED = new Set<ClientMessage["type"]>(["submit", "status", "confused", "progress", "flag"]);
const OUTBOX_TTL_MS = 3 * 60_000;
const PING_EVERY_MS = 15_000;
const DEAD_AFTER_MS = 35_000;

export class Session implements vscode.Disposable {
  private state: SessionSnapshot;
  private ws: WebSocket | null = null;
  private token: string | null = null;
  private pendingName: string | null = null;
  private retry = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  /** Когда от сервера последний раз что-то приходило (в т.ч. pong) — для «зависшего» соединения. */
  private lastSeen = 0;
  /**
   * Очередь ученика на время обрыва: ответ, статус, прогресс не теряются,
   * а уходят сами после переподключения. Старше 3 минут — выбрасываются.
   */
  private outbox: { msg: ClientMessage; at: number }[] = [];
  /** Сервер подтвердил вход ученика на текущем соединении (до этого его сообщения отклонит). */
  private joinedHere = false;
  private listeners = new Set<Listener>();
  private disposed = false;
  /** Разница «часы сервера − мои часы», мс (обновляется сообщением state). */
  private clock = { offset: 0 };
  /** Вызывается, когда началась игра (расширение открывает панель игры). */
  onGameStarted: (() => void) | null = null;
  /** Игра закончилась, комната вернулась в урок (ученику закрываем панель игры). */
  onBackToLesson: (() => void) | null = null;

  constructor(private readonly ctx: vscode.ExtensionContext) {
    this.state = { ...EMPTY_SESSION, savedName: ctx.globalState.get<string>(NAME_KEY, "") };
  }

  get snapshot(): SessionSnapshot {
    return this.state;
  }

  get serverUrl(): string {
    const url = vscode.workspace.getConfiguration("codearena").get<string>("serverUrl", "").trim();
    return url.replace(/\/+$/, "");
  }

  onMessage(fn: Listener): vscode.Disposable {
    this.listeners.add(fn);
    return { dispose: () => this.listeners.delete(fn) };
  }

  /** Восстановить прошлую сессию (VS Code перезапустился посреди урока). */
  async restore(): Promise<void> {
    const saved = this.ctx.globalState.get<Saved>(SAVED_KEY);
    if (!saved || Date.now() - saved.at > SAVED_TTL || this.state.role !== "none") return;
    if (!(await this.roomExists(saved.code).catch(() => false))) {
      await this.ctx.globalState.update(SAVED_KEY, undefined);
      return;
    }
    this.token = saved.token;
    this.pendingName = saved.name ?? this.state.savedName;
    this.set({ role: saved.role, code: saved.code, status: "connecting", ...this.links(saved.code, saved.role) });
    if (saved.role === "teacher") this.setWatchLink(saved.code, saved.token);
    this.connect();
  }

  /* ─────────────── Ученик ─────────────── */

  async join(code: string, name: string): Promise<void> {
    this.closeSocket();
    this.set({ ...EMPTY_SESSION, savedName: name, busy: true });
    await this.ctx.globalState.update(NAME_KEY, name);

    let exists: boolean;
    try {
      exists = await this.roomExists(code);
    } catch (e) {
      const message = (e as Error).message === "too_many" ? "too_many" : `net:${classify(e).problem}`;
      return this.set({ busy: false, error: { field: "general", message } });
    }
    if (!exists) return this.set({ busy: false, error: { field: "code", message: "bad_code" } });

    // Тот же код, что в прошлый раз — пробуем вернуться со своим токеном.
    const saved = this.ctx.globalState.get<Saved>(SAVED_KEY);
    this.token = saved?.role === "student" && saved.code === code ? saved.token : null;
    this.pendingName = name;
    this.set({ role: "student", code, status: "connecting" });
    this.connect();
  }

  /* ─────────────── Учитель ─────────────── */

  async createRoom(): Promise<void> {
    this.closeSocket();
    this.set({ ...EMPTY_SESSION, savedName: this.state.savedName, busy: true });
    try {
      const r = await fetchJson<unknown>(`${this.serverUrl}/rooms`, { method: "POST" });
      if (r.status === 429) return this.set({ busy: false, error: { field: "general", message: "too_many" } });
      if (r.status < 200 || r.status >= 300) throw new NetError("http", String(r.status));
      const { code, teacherToken } = CreateRoomResponse.parse(r.body);
      this.token = teacherToken;
      await this.save({ role: "teacher", code, token: teacherToken, at: Date.now() });
      this.set({ role: "teacher", code, status: "connecting", busy: false, ...this.links(code, "teacher") });
      this.setWatchLink(code, teacherToken);
      this.connect();
    } catch (e) {
      this.set({ busy: false, error: { field: "general", message: `net:${classify(e).problem}` } });
    }
  }

  /** Отправить сообщение серверу (команды учителя, ответы ученика). */
  send(msg: ClientMessage): boolean {
    const ok = ClientMessage.safeParse(msg);
    if (!ok.success) return false;
    const online = this.ws?.readyState === WebSocket.OPEN && (this.state.role !== "student" || this.joinedHere);
    if (online) {
      this.ws!.send(JSON.stringify(ok.data));
      return true;
    }
    // Обрыв: важное от ученика — в очередь, уйдёт после переподключения.
    if (this.state.role === "student" && QUEUED.has(ok.data.type)) {
      const m = ok.data;
      // Статус и прогресс — важен только последний; ответы и флаги — все.
      if (m.type === "status" || m.type === "progress" || m.type === "confused") this.outbox = this.outbox.filter((x) => x.msg.type !== m.type);
      this.outbox.push({ msg: m, at: Date.now() });
      return true;
    }
    return false;
  }

  /** Отправить накопленное за время обрыва (после «joined»). */
  private flushOutbox(): void {
    const fresh = this.outbox.filter((x) => Date.now() - x.at < OUTBOX_TTL_MS);
    this.outbox = [];
    for (const { msg } of fresh) this.ws?.send(JSON.stringify(msg));
  }

  /** Ответ ученика на текущее задание. */
  answer(taskId: string, answer: number | string): void {
    const g = this.state.game;
    if (!g || g.phase !== "playing" || g.task?.id !== taskId || g.myAnswer !== null) return;
    this.send({ type: "submit", taskId, answer });
  }

  /* ─────────────── Урок ─────────────── */

  /** Ученик: «пишу / готово / не понял». Показываем сразу, сервер подтвердит. */
  setStatus(status: LessonStatus): void {
    if (this.state.role !== "student" || !this.state.me) return;
    this.set({ lesson: { ...this.state.lesson, myStatus: status } });
    this.send({ type: "status", status });
  }

  /** Ученик: анонимное «объясните ещё раз» — один раз на шаг урока. */
  confused(): void {
    if (this.state.role !== "student" || !this.state.me || this.state.lesson.iConfused) return;
    this.set({ lesson: { ...this.state.lesson, iConfused: true } });
    this.send({ type: "confused" });
  }

  /** Изменить состояние урока локально (модули урока: показ кода, файл урока, прогресс). */
  patchLesson(patch: Partial<SessionSnapshot["lesson"]>): void {
    this.set({ lesson: { ...this.state.lesson, ...patch } });
  }

  /** Локальные изменения игры (например, результат прогона тестов у ученика). */
  patchGame(patch: Partial<GameSnapshot>): void {
    if (!this.state.game) return;
    this.set({ game: { ...this.state.game, ...patch } });
  }

  /** Выйти из комнаты (учитель при этом закрывает комнату). */
  async leave(): Promise<void> {
    if (this.state.role === "teacher") this.send({ type: "close_room" });
    await this.ctx.globalState.update(SAVED_KEY, undefined);
    this.closeSocket();
    this.token = null;
    this.set({ ...EMPTY_SESSION, savedName: this.state.savedName });
  }

  /* ─────────────── Соединение ─────────────── */

  private connect(): void {
    if (this.disposed || !this.state.code) return;
    const base = this.serverUrl.replace(/^http/, "ws");
    const q = this.state.role === "teacher" && this.token ? `?teacher=${encodeURIComponent(this.token)}` : "";
    // Медленная сеть: на подключение 15 секунд, потом — новая попытка.
    const ws = new WebSocket(`${base}/rooms/${this.state.code}/ws${q}`, { handshakeTimeout: 15_000 });
    this.ws = ws;
    this.lastSeen = Date.now();
    this.joinedHere = false;

    ws.on("open", () => {
      if (ws !== this.ws) return;
      this.retry = 0;
      if (this.state.role === "student") {
        ws.send(JSON.stringify({ type: "join", name: this.pendingName ?? this.state.savedName, token: this.token ?? undefined, patches: true }));
      } else {
        this.set({ status: "online" });
      }
      this.startPing();
    });

    ws.on("message", (data) => {
      if (ws !== this.ws) return;
      this.lastSeen = Date.now();
      const msg = parseServerMessage(data.toString());
      if (msg) void this.onServer(msg);
    });

    ws.on("unexpected-response", (_req, res) => {
      // 404 — комнаты больше нет, 403 — не тот токен учителя.
      if (res.statusCode === 404 || res.statusCode === 403) void this.end("room_closed");
    });

    ws.on("close", (code) => {
      if (ws !== this.ws) return;
      this.stopPing();
      if (code === 4001) return void this.end("kicked");
      if (code === 4004) return void this.end("room_closed");
      if (code === 4002) return; // открыли в другом окне VS Code
      this.scheduleReconnect();
    });

    ws.on("error", () => {
      /* обработает close */
    });
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.state.role === "none" || this.state.ended) return;
    this.set({ status: "reconnecting" });
    // 0.5, 1, 2, 4, 8, потом каждые 10 секунд.
    const delay = Math.min(10_000, 500 * 2 ** this.retry++);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  private startPing(): void {
    this.stopPing();
    // Сервер отвечает на ping без пробуждения комнаты — бесплатно.
    // На плохом Wi-Fi соединение может «зависнуть»: снаружи открыто, а данные не идут.
    // Нет ответа дольше 35 секунд — рвём сами и переподключаемся, а не ждём минутами.
    this.lastSeen = Date.now();
    this.pingTimer = setInterval(() => {
      const ws = this.ws;
      if (ws?.readyState !== WebSocket.OPEN) return;
      if (Date.now() - this.lastSeen > DEAD_AFTER_MS) return void ws.terminate();
      ws.send('{"type":"ping"}');
    }, PING_EVERY_MS);
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private async onServer(msg: ServerMessage): Promise<void> {
    switch (msg.type) {
      case "joined": {
        this.token = msg.token;
        const name = this.pendingName ?? this.state.savedName;
        await this.save({ role: "student", code: this.state.code!, token: msg.token, name, at: Date.now() });
        this.set({ status: "online", busy: false, error: null, me: { playerId: msg.playerId, name, team: msg.team } });
        this.joinedHere = true;
        this.flushOutbox();
        break;
      }
      case "lobby": {
        const lobby = { code: msg.code, mode: msg.mode, teams: msg.teams, players: msg.players };
        const meInfo = this.state.me && msg.players.find((p) => p.id === this.state.me!.playerId);
        this.set({
          lobby,
          me: meInfo ? { playerId: meInfo.id, name: meInfo.name, team: meInfo.team } : this.state.me,
        });
        // Учитель переподключился — продлеваем сохранённую сессию.
        if (this.state.role === "teacher") await this.touchSaved();
        break;
      }
      case "error": {
        if (msg.code === "name_taken" && this.state.role === "student" && !this.state.me) {
          this.closeSocket();
          this.set({ role: "none", status: "idle", busy: false, error: { field: "name", message: "name_taken" } });
        } else {
          this.emit({ type: "toast", text: msg.message });
        }
        break;
      }
      case "game_started":
      case "task":
      case "answered":
      case "reveal":
      case "result":
      case "state":
      case "game_over":
      case "game_reset":
      // Учителю: отправки учеников (в т.ч. неверные) и флаги анти-чита — без них
      // панель учителя показывала всех «думающими» и пустую таблицу нарушений.
      case "teacher_feed":
      case "flags": {
        const wasIdle = !this.state.game || this.state.game.phase === "over";
        const next = applyGameMessage(this.state.game, msg, this.clock);
        if (next !== undefined) this.set({ game: next });
        if (msg.type === "game_started" && wasIdle) this.onGameStarted?.();
        if (msg.type === "game_reset") this.onBackToLesson?.();
        break;
      }
      case "lesson_state":
        this.set({ lesson: { ...this.state.lesson, checkpoint: msg.checkpoint, statuses: msg.statuses, confused: msg.confused, progress: msg.progress } });
        break;
      case "lesson_me": {
        const newStep = msg.checkpoint !== this.state.lesson.checkpoint;
        this.set({
          lesson: { ...this.state.lesson, checkpoint: msg.checkpoint, myStatus: msg.status, iConfused: msg.confused, ...(newStep ? { myProgress: null, refFile: null } : {}) },
        });
        break;
      }
      case "lesson_share":
      case "lesson_patch":
        this.patchLesson({ share: { fileName: msg.fileName, line: msg.line, version: msg.version } });
        break;
      case "lesson_share_off":
        this.patchLesson({ share: null });
        break;
      case "checkpoint":
        this.patchLesson({ checkpoint: msg.checkpoint, refFile: msg.fileName || null });
        break;
      case "kicked":
        await this.end("kicked");
        break;
      case "room_closed":
        await this.end("room_closed");
        break;
      default:
        break;
    }
    this.emit({ type: "server", msg });
  }

  private async end(reason: "kicked" | "room_closed"): Promise<void> {
    await this.ctx.globalState.update(SAVED_KEY, undefined);
    this.closeSocket();
    this.token = null;
    this.set({ ...EMPTY_SESSION, savedName: this.state.savedName, ended: reason, code: this.state.code, lesson: EMPTY_LESSON });
  }

  /* ─────────────── Утилиты ─────────────── */

  private async roomExists(code: string): Promise<boolean> {
    const r = await fetchJson<{ exists?: boolean }>(`${this.serverUrl}/rooms/${code}`);
    if (r.status === 429) throw new Error("too_many");
    if (r.status < 200 || r.status >= 300) throw new NetError("http", String(r.status));
    return r.body?.exists === true;
  }

  /** Учитель: ссылка «смотреть с телефона» (токен наблюдателя считается из токена учителя). */
  private setWatchLink(code: string, teacherToken: string): void {
    void watchToken(teacherToken).then((t) => {
      if (this.state.role === "teacher" && this.state.code === code) this.set({ watchLink: watchUrl(this.serverUrl, code, t) });
    });
  }

  private links(code: string, role: "student" | "teacher"): Pick<SessionSnapshot, "link" | "webLink"> {
    if (role !== "teacher") return { link: null, webLink: null };
    const id = `${this.ctx.extension.packageJSON.publisher}.${this.ctx.extension.packageJSON.name}`;
    return {
      link: `${vscode.env.uriScheme}://${id}/join?code=${code}`,
      webLink: `${this.serverUrl}/j/${code}`,
    };
  }

  private async save(s: Saved): Promise<void> {
    await this.ctx.globalState.update(SAVED_KEY, s);
  }

  private async touchSaved(): Promise<void> {
    const s = this.ctx.globalState.get<Saved>(SAVED_KEY);
    if (s) await this.save({ ...s, at: Date.now() });
  }

  private closeSocket(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.stopPing();
    const ws = this.ws;
    this.ws = null;
    if (ws && ws.readyState <= WebSocket.OPEN) ws.close(1000);
  }

  private set(patch: Partial<SessionSnapshot>): void {
    this.state = { ...this.state, ...patch };
    this.emit({ type: "session", session: this.state });
  }

  private emit(msg: HostToUi): void {
    for (const l of this.listeners) l(msg);
  }

  dispose(): void {
    this.disposed = true;
    this.closeSocket();
    this.listeners.clear();
  }
}

