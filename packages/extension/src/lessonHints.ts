import * as vscode from "vscode";
import { basename } from "node:path";
import type { ServerMessage } from "@codearena/shared";
import { LessonFs } from "./lessonFs.ts";
import { LESSON_FILE_KEY } from "./lessonLive.ts";
import { findFixLine, relocateHints, type TrackedHint } from "./hintTrack.ts";
import type { Session } from "./session.ts";

/**
 * Подсказки на строке.
 * Учитель смотрит код ученика (VS Code или телефон), ставит курсор на строку и пишет коротко:
 * «тут не закрыт тег». У ученика строка подсвечивается, текст учителя — рядом с ней.
 * Ученик исправил строку — подсказка пропала. Код ученика учитель не меняет.
 */
const ru = () => vscode.env.language.toLowerCase().startsWith("ru");
const L = {
  title: (name: string, line: number) => (ru() ? `Подсказка для ${name} · строка ${line}` : `Hint for ${name} · line ${line}`),
  prompt: () => (ru() ? "Ученик увидит её у себя рядом с этой строкой" : "The student will see it next to this line"),
  placeholder: () => (ru() ? "Например: тут не закрыт тег <p>" : "For example: the <p> tag isn't closed here"),
  empty: () => (ru() ? "Напишите подсказку" : "Write a hint"),
  notStudentCode: () => (ru() ? "Сначала откройте код ученика: «Посмотреть код» в панели учителя" : "Open a student's code first: «View code» in the teacher panel"),
  sent: () => (ru() ? "$(check) Подсказка отправлена" : "$(check) Hint sent"),
  howTo: () => (ru() ? "$(edit) Наведите на строку и нажмите «+» у её номера — подсказка ученику" : "$(edit) Hover a line and click «+» by its number to send the student a hint"),
  got: (line: number, text: string) => (ru() ? `Учитель: строка ${line} — «${text}»` : `Teacher: line ${line} — «${text}»`),
  show: () => (ru() ? "Показать" : "Show"),
  commentAuthor: (name: string) => (ru() ? `Подсказка для ${name}` : `Hint for ${name}`),
  commentSent: (n: number) => (ru() ? `Отправлено ученику · строка ${n}` : `Sent to the student · line ${n}`),
  commentPrompt: () => (ru() ? "Подсказка ученику на этой строке…" : "Hint for the student on this line…"),
  commentPlaceholder: () => (ru() ? "Например: тут не закрыт тег <p>" : "For example: the <p> tag isn't closed here"),
  hover: (n: number) => (ru() ? `$(edit) Подсказать на строке ${n}` : `$(edit) Hint on line ${n}`),
  lens: (name: string) => (ru() ? `$(edit) Подсказать ${name}: «+» у номера строки с ошибкой или нажмите здесь` : `$(edit) Hint ${name}: «+» by the number of the line with the mistake, or click here`),
  fixButton: () => (ru() ? "Предложить исправление…" : "Suggest a fix…"),
  fixTitle: (name: string, line: number) => (ru() ? `Исправление для ${name} · строка ${line}` : `Fix for ${name} · line ${line}`),
  fixPrompt: () => (ru() ? "Поправьте строку — ученик увидит «было → стало» и сам решит, принять ли" : "Edit the line — the student sees «before → after» and decides whether to accept"),
  fixDefault: () => (ru() ? "Исправление от учителя" : "A fix from the teacher"),
  fixSent: (n: number) => (ru() ? `Исправление предложено · строка ${n}` : `Fix suggested · line ${n}`),
  fixHover: (n: number) => (ru() ? `$(lightbulb) Предложить исправление строки ${n}` : `$(lightbulb) Suggest a fix for line ${n}`),
  gotFix: (line: number, text: string) => (ru() ? `Учитель предлагает исправление на строке ${line}: «${text}»` : `The teacher suggests a fix on line ${line}: «${text}»`),
  accept: () => (ru() ? "Принять" : "Accept"),
  acceptLens: () => (ru() ? "$(check) Принять исправление учителя" : "$(check) Accept the teacher's fix"),
  dismissLens: () => (ru() ? "$(close) Отклонить" : "$(close) Dismiss"),
  was: () => (ru() ? "Было" : "Before"),
  now: () => (ru() ? "Стало" : "After"),
  fixGone: () => (ru() ? "Строка уже изменилась — исправление не применено" : "The line has changed — the fix wasn't applied"),
  inlineFix: () => (ru() ? " · исправление — кнопки над строкой" : " · fix — buttons above the line"),
  inline: (text: string) => `   ${ru() ? "Учитель" : "Teacher"}: ${text.length > 110 ? text.slice(0, 107) + "…" : text}`,
};

interface PeekOwner {
  playerId: string;
  name: string;
  fileName: string;
}

export class LessonHints implements vscode.Disposable {
  private disposables: vscode.Disposable[] = [];
  /** Ученик: подсказки по документам. */
  private mine = new Map<string, TrackedHint[]>();
  /** Учитель: чей это открытый код и какие подсказки уже отправлены. */
  private owners = new Map<string, PeekOwner>();
  private sent = new Map<string, { line: number; text: string }[]>();

  private lensChanged = new vscode.EventEmitter<void>();
  /** «+» у строк кода ученика — как комментарии на ревью кода. */
  private comments = (() => {
    const c = vscode.comments.createCommentController("codearena.hints", "CodeArena");
    c.commentingRangeProvider = {
      provideCommentingRanges: (doc) =>
        this.session.snapshot.role === "teacher" && this.owners.has(doc.uri.toString()) && doc.lineCount > 0 ? [new vscode.Range(0, 0, doc.lineCount - 1, 0)] : [],
    };
    c.options = { prompt: L.commentPrompt(), placeHolder: L.commentPlaceholder() };
    return c;
  })();
  /** Зелёная строка + иконка-карандаш у номера строки (SVG для тёмной и светлой темы). */
  private deco: vscode.TextEditorDecorationType;
  private icon: { dark: vscode.Uri; light: vscode.Uri };

  constructor(
    private readonly ctx: vscode.ExtensionContext,
    private readonly session: Session,
  ) {
    this.icon = { dark: vscode.Uri.joinPath(ctx.extensionUri, "media", "hint-dark.svg"), light: vscode.Uri.joinPath(ctx.extensionUri, "media", "hint-light.svg") };
    this.deco = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor("codearena.hintBackground"),
      overviewRulerColor: new vscode.ThemeColor("codearena.hintForeground"),
      overviewRulerLane: vscode.OverviewRulerLane.Right,
      gutterIconSize: "75%",
      dark: { gutterIconPath: this.icon.dark },
      light: { gutterIconPath: this.icon.light },
    });
    this.disposables.push(
      this.deco,
      vscode.commands.registerCommand("codearena.hintLine", (args?: { line?: number; text?: string }) => this.hintLine(args)),
      vscode.commands.registerCommand("codearena.hintSubmit", (reply: { thread: vscode.CommentThread; text: string }) => this.submitFromComment(reply)),
      vscode.commands.registerCommand("codearena.hintSuggestFix", (reply: { thread: vscode.CommentThread; text: string }) => this.suggestFromComment(reply)),
      vscode.commands.registerCommand("codearena.suggestFix", (args?: { uri?: string; line?: number; now?: string; text?: string }) => this.suggestFix(args)),
      vscode.commands.registerCommand("codearena.acceptFix", (args: { uri: string; line: number }) => this.acceptFix(args)),
      vscode.commands.registerCommand("codearena.dismissHint", (args: { uri: string; line: number }) => this.dismiss(args)),
      // Ученик: над строкой с исправлением — «Принять / Отклонить», при наведении — «было → стало».
      vscode.languages.registerCodeLensProvider({ scheme: "file" }, {
        onDidChangeCodeLenses: this.lensChanged.event,
        provideCodeLenses: (doc) =>
          (this.mine.get(doc.uri.toString()) ?? [])
            .filter((h) => h.fix && h.line < doc.lineCount)
            .flatMap((h) => {
              const range = new vscode.Range(h.line, 0, h.line, 0);
              const args = [{ uri: doc.uri.toString(), line: h.line + 1 }];
              return [
                new vscode.CodeLens(range, { title: L.acceptLens(), command: "codearena.acceptFix", arguments: args }),
                new vscode.CodeLens(range, { title: L.dismissLens(), command: "codearena.dismissHint", arguments: args }),
              ];
            }),
      }),
      vscode.languages.registerHoverProvider({ scheme: "file" }, {
        provideHover: (doc, pos) => {
          const h = (this.mine.get(doc.uri.toString()) ?? []).find((x) => x.fix && x.line === pos.line);
          if (!h?.fix) return undefined;
          const md = new vscode.MarkdownString().appendMarkdown(`**${L.was()}**`).appendCodeblock(h.fix.was, doc.languageId).appendMarkdown(`**${L.now()}**`).appendCodeblock(h.fix.now, doc.languageId);
          return new vscode.Hover(md, doc.lineAt(pos.line).range);
        },
      }),
      this.comments,
      this.lensChanged,
      // Код ученика у учителя: наведение на строку — «Подсказать на строке N».
      vscode.languages.registerHoverProvider({ scheme: LessonFs.scheme }, {
        provideHover: (doc, pos) => {
          if (this.session.snapshot.role !== "teacher" || !this.owners.has(doc.uri.toString())) return undefined;
          const args = encodeURIComponent(JSON.stringify([{ line: pos.line + 1, uri: doc.uri.toString() }]));
          const md = new vscode.MarkdownString(`[${L.hover(pos.line + 1)}](command:codearena.hintLine?${args}) &nbsp;·&nbsp; [${L.fixHover(pos.line + 1)}](command:codearena.suggestFix?${args})`, true);
          md.isTrusted = { enabledCommands: ["codearena.hintLine", "codearena.suggestFix"] };
          return new vscode.Hover(md, doc.lineAt(pos.line).range);
        },
      }),
      // …и строка над кодом, чтобы возможность было видно сразу.
      vscode.languages.registerCodeLensProvider({ scheme: LessonFs.scheme }, {
        onDidChangeCodeLenses: this.lensChanged.event,
        provideCodeLenses: (doc) => {
          const owner = this.owners.get(doc.uri.toString());
          if (this.session.snapshot.role !== "teacher" || !owner) return [];
          return [new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), { title: L.lens(owner.name), command: "codearena.hintLine", arguments: [{ uri: doc.uri.toString() }] })];
        },
      }),
      vscode.workspace.onDidChangeTextDocument((e) => this.onDocChange(e.document)),
      vscode.window.onDidChangeVisibleTextEditors(() => this.decorateAll()),
      session.onMessage((m) => {
        if (m.type === "server") this.onServer(m.msg);
        if (m.type === "session" && m.session.role === "none") this.clear();
      }),
    );
  }

  /** Для тестов: открыть ветку «+» у строки (как клик по плюсу) и отправить из неё. */
  testComment(uri: string, line: number, text: string): vscode.CommentThread {
    const thread = this.comments.createCommentThread(vscode.Uri.parse(uri), new vscode.Range(line - 1, 0, line - 1, 0), []);
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    this.submitFromComment({ thread, text });
    return thread;
  }

  /** Для тестов: подсказки ученика (строки с 1). */
  list(): { file: string; line: number; text: string }[] {
    return [...this.mine].flatMap(([uri, hs]) => hs.map((h) => ({ file: basename(vscode.Uri.parse(uri).path), uri, line: h.line + 1, text: h.text, fix: h.fix ?? null })));
  }

  private onServer(msg: ServerMessage): void {
    const role = this.session.snapshot.role;
    if (msg.type === "peek_code" && role === "teacher") {
      const uri = LessonFs.uri(`/students/${msg.name}/${msg.fileName || "code.txt"}`).toString();
      this.owners.set(uri, { playerId: msg.playerId, name: msg.name, fileName: msg.fileName });
      this.lensChanged.fire();
      void vscode.window.setStatusBarMessage(L.howTo(), 8000);
      setTimeout(() => this.decorateAll(), 300);
    }
    if (msg.type === "hint_sent") void vscode.window.setStatusBarMessage(L.sent(), 3000);
    if (msg.type === "hint" && role === "student") void this.receive(msg.line, msg.text, msg.fileName, msg.fix);
  }

  /* ─────────────── Учитель ─────────────── */

  private async hintLine(args?: { line?: number; text?: string; uri?: string }): Promise<void> {
    // Из наведения/CodeLens приходит uri: редактор с кодом ученика может быть не в фокусе.
    const ed =
      (args?.uri && vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === args.uri)) ||
      vscode.window.activeTextEditor ||
      vscode.window.visibleTextEditors.find((e) => this.owners.has(e.document.uri.toString()));
    const owner = ed && this.owners.get(ed.document.uri.toString());
    if (!ed || !owner) return void vscode.window.showInformationMessage(L.notStudentCode());
    const line = args?.line ?? ed.selection.active.line + 1;
    const text =
      args?.text ??
      (await vscode.window.showInputBox({
        title: L.title(owner.name, line),
        prompt: L.prompt(),
        placeHolder: L.placeholder(),
        validateInput: (v) => (v.trim() ? null : L.empty()),
      }));
    if (!text?.trim()) return;
    this.sendHint(ed.document.uri.toString(), line, text);
  }

  /** Отправить подсказку ученику, чей код открыт по uri (строка с 1). */
  private sendHint(uri: string, line: number, text: string, fix?: { was: string; now: string }): boolean {
    const owner = this.owners.get(uri);
    if (!owner || !text.trim()) return false;
    this.session.send({ type: "hint", playerId: owner.playerId, line, text: text.trim().slice(0, 300), fileName: owner.fileName || undefined, ...(fix ? { fix } : {}) });
    const list = (this.sent.get(uri) ?? []).filter((h) => h.line !== line - 1);
    list.push({ line: line - 1, text: text.trim() });
    this.sent.set(uri, list);
    this.decorateAll();
    return true;
  }

  /**
   * «Предложить исправление»: поле с текущей строкой ученика, учитель правит её.
   * Ученик увидит «было → стало» и кнопки «Принять / Отклонить».
   */
  private async suggestFix(args?: { uri?: string; line?: number; now?: string; text?: string }): Promise<{ was: string; now: string } | null> {
    const ed =
      (args?.uri && vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === args.uri)) ||
      vscode.window.activeTextEditor ||
      vscode.window.visibleTextEditors.find((e) => this.owners.has(e.document.uri.toString()));
    const owner = ed && this.owners.get(ed.document.uri.toString());
    if (!ed || !owner) return void vscode.window.showInformationMessage(L.notStudentCode()), null;
    const line = args?.line ?? ed.selection.active.line + 1;
    if (line < 1 || line > ed.document.lineCount) return null;
    const was = ed.document.lineAt(line - 1).text;
    const now =
      args?.now ??
      (await vscode.window.showInputBox({ title: L.fixTitle(owner.name, line), prompt: L.fixPrompt(), value: was, valueSelection: [was.length - was.trimStart().length, was.length] }));
    if (now === undefined || now === was) return null;
    const text = args?.text?.trim() || L.fixDefault();
    return this.sendHint(ed.document.uri.toString(), line, text, { was, now: now.slice(0, 2000) }) ? { was, now } : null;
  }

  /** Кнопка «Предложить исправление…» в ветке «+»: текст из поля — пояснение. */
  private async suggestFromComment(reply: { thread: vscode.CommentThread; text: string }): Promise<void> {
    const { thread, text } = reply;
    const line = (thread.range?.start.line ?? 0) + 1;
    const owner = this.owners.get(thread.uri.toString());
    const res = await this.suggestFix({ uri: thread.uri.toString(), line, text });
    if (!res || !owner) return;
    const body = new vscode.MarkdownString().appendText((text.trim() || L.fixDefault()) + "\n\n").appendCodeblock(res.now);
    thread.comments = [...thread.comments, { body, mode: vscode.CommentMode.Preview, author: { name: L.commentAuthor(owner.name), iconPath: this.icon.dark } }];
    thread.label = L.fixSent(line);
    thread.canReply = true;
  }

  /**
   * «+» у номера строки в коде ученика (комментарии VS Code): поле прямо под строкой,
   * «Отправить ученику» — подсказка уходит, а в ветке остаётся отправленный текст.
   */
  private submitFromComment(reply: { thread: vscode.CommentThread; text: string }): void {
    const { thread, text } = reply;
    const uri = thread.uri.toString();
    const owner = this.owners.get(uri);
    const line = (thread.range?.start.line ?? 0) + 1;
    if (!owner || !this.sendHint(uri, line, text)) return;
    thread.comments = [
      ...thread.comments,
      { body: text.trim(), mode: vscode.CommentMode.Preview, author: { name: L.commentAuthor(owner.name), iconPath: this.icon.dark } },
    ];
    thread.label = L.commentSent(line);
    thread.canReply = true;
  }

  /* ─────────────── Ученик ─────────────── */

  /** Файл, к которому относится подсказка: файл урока, иначе открытый файл с тем же именем. */
  private async target(fileName: string): Promise<vscode.TextDocument | null> {
    const same = (d: vscode.TextDocument) => !fileName || basename(d.fileName) === fileName;
    // Во время игры подсказка — к файлу задачи, который сейчас открыт у ученика.
    const g = this.session.snapshot.game;
    const playing = !!g && g.phase !== "over";
    const activeDoc = vscode.window.activeTextEditor?.document;
    if (playing && !fileName && activeDoc?.uri.scheme === "file") return activeDoc;
    const saved = this.ctx.workspaceState.get<string>(LESSON_FILE_KEY);
    const lesson = saved ? await vscode.workspace.openTextDocument(vscode.Uri.parse(saved)).then((d) => d, () => null) : null;
    if (lesson && same(lesson)) return lesson;
    const active = vscode.window.activeTextEditor?.document;
    if (active?.uri.scheme === "file" && same(active)) return active;
    const visible = vscode.window.visibleTextEditors.map((e) => e.document).find((d) => d.uri.scheme === "file" && same(d));
    if (visible) return visible;
    if (fileName) {
      const [found] = await vscode.workspace.findFiles(`**/${fileName}`, "**/node_modules/**", 1);
      if (found) return vscode.workspace.openTextDocument(found);
    }
    return lesson ?? (active?.uri.scheme === "file" ? active : null);
  }

  private async receive(line: number, text: string, fileName: string, fix?: { was: string; now: string }): Promise<void> {
    const doc = await this.target(fileName);
    if (!doc) return void vscode.window.showInformationMessage(L.got(line, text));
    let idx = Math.max(0, Math.min(line - 1, doc.lineCount - 1));
    // Исправление — к строке с тем текстом, что видел учитель (ученик мог сдвинуть код).
    if (fix) {
      const found = findFixLine(doc.getText().split(/\r?\n/), idx, fix.was);
      if (found >= 0) idx = found;
    }
    const key = doc.uri.toString();
    const list = (this.mine.get(key) ?? []).filter((h) => h.line !== idx);
    list.push({ line: idx, anchor: doc.lineAt(idx).text, text, ...(fix ? { fix } : {}) });
    this.mine.set(key, list);
    this.decorateAll();
    const choice = fix
      ? await vscode.window.showInformationMessage(L.gotFix(idx + 1, text), L.show(), L.accept())
      : await vscode.window.showInformationMessage(L.got(idx + 1, text), L.show());
    if (choice === L.accept()) return void (await this.acceptFix({ uri: key, line: (this.mine.get(key)?.find((h) => h.text === text)?.line ?? idx) + 1 }));
    if (choice) {
      const ed = await vscode.window.showTextDocument(doc, { preview: false });
      const cur = this.mine.get(key)?.find((h) => h.text === text)?.line ?? idx;
      ed.selection = new vscode.Selection(cur, 0, cur, 0);
      ed.revealRange(new vscode.Range(cur, 0, cur, 0), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }
  }

  /** Ученик принял исправление: строка заменяется на вариант учителя (подсказка уходит сама). */
  private async acceptFix(args: { uri: string; line: number }): Promise<boolean> {
    const h = (this.mine.get(args.uri) ?? []).find((x) => x.fix && x.line === args.line - 1);
    if (!h?.fix) return false;
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(args.uri));
    if (h.line >= doc.lineCount || doc.lineAt(h.line).text !== h.anchor) {
      void vscode.window.showWarningMessage(L.fixGone());
      this.dismiss(args);
      return false;
    }
    const edit = new vscode.WorkspaceEdit();
    edit.replace(doc.uri, doc.lineAt(h.line).range, h.fix.now);
    return vscode.workspace.applyEdit(edit);
  }

  private dismiss(args: { uri: string; line: number }): void {
    const list = (this.mine.get(args.uri) ?? []).filter((x) => x.line !== args.line - 1);
    if (list.length) this.mine.set(args.uri, list);
    else this.mine.delete(args.uri);
    this.decorateAll();
  }

  private onDocChange(doc: vscode.TextDocument): void {
    const key = doc.uri.toString();
    const list = this.mine.get(key);
    if (list?.length) {
      const lines = doc.getText().split(/\r?\n/);
      const next = relocateHints(list, lines);
      if (next.length) this.mine.set(key, next);
      else this.mine.delete(key);
      this.decorateAll();
    } else if (this.sent.has(key)) this.decorateAll();
  }

  private decorateAll(): void {
    this.lensChanged.fire();
    for (const ed of vscode.window.visibleTextEditors) {
      const key = ed.document.uri.toString();
      const hs = this.mine.get(key) ?? this.sent.get(key) ?? [];
      ed.setDecorations(
        this.deco,
        hs
          .filter((h) => h.line < ed.document.lineCount)
          .map((h) => ({
            range: new vscode.Range(h.line, 0, h.line, 0),
            hoverMessage: new vscode.MarkdownString().appendText(L.inline(h.text).trim()),
            renderOptions: { after: { contentText: L.inline(h.text) + ("fix" in h && h.fix ? L.inlineFix() : ""), color: new vscode.ThemeColor("codearena.hintForeground"), fontStyle: "italic" } },
          })),
      );
    }
  }

  private clear(): void {
    this.mine.clear();
    this.owners.clear();
    this.sent.clear();
    this.decorateAll();
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}
