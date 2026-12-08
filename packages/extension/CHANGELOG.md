# Changelog

## 0.4.4

- Author line on the start screen: Ahmed Kadyrov, Innovative College of IT and Business student.

## 0.4.3

- **Suggest a fix**: in a student's code, next to «Send to the student» there is **«Suggest a fix…»** — a box opens
  with the student's line, you correct it and send. The student sees the line highlighted with «✓ Accept the teacher's
  fix» / «✕ Dismiss» above it and «before → after» on hover; accepting replaces the line. If the student's code moved,
  the fix finds its line by text; if the line was already changed, nothing is overwritten. In games: «Fix the line»
  under a line of a student's code.
- **Hints look calmer**: a green line with a pencil icon by the line number instead of the yellow speech bubble emoji,
  in VS Code, in games and on the phone.
- **Write a hint right next to a student's line in VS Code**: open a student's code, hover a line and click the «+»
  by its number — a box opens under the line, type and press «Send to the student». The student sees it on that line
  in their editor. Sent hints stay under the line and in the Comments panel. (Typing into the student's file itself
  is still impossible on purpose — the student fixes the code.)
- **Showing your file uses far less Wi-Fi**: while you type, students get only the changed piece instead of the
  whole file 2–3 times a second (one edit of a 2.5 KB file: 49 bytes instead of 2.5 KB; for a class of 30 that is
  tens of times less traffic). A student who missed a piece during a Wi-Fi blink gets the whole file again
  automatically. Students on older versions still get the whole file, so nobody has to update at the same time.
  Needs the updated server.

## 0.4.2

- **Steadier on weak Wi-Fi**:
  - an answer, status or progress sent while the connection blinks is no longer lost — it is sent as soon as
    the connection is back (checked by a test that drops the «Wi-Fi» right when the student answers);
  - a frozen connection (looks open, nothing arrives) is noticed in under a minute and reconnected automatically;
  - creating and joining a room try three times with 10, 15 and 20 s timeouts instead of giving up after 8 s.
- **Clear connection errors**: instead of «can't reach the server» the student or teacher sees why — the network
  can't find the server, intercepts the secure connection, drops it, shows a Wi-Fi sign-in page, or is too slow.
  A **«Check the connection»** button (and command) tests DNS, HTTPS and the live connection step by step and
  gives a report to show the network admin.

## 0.4.1

- **Fixed: the teacher didn't see students' submissions in «Find the bug» and Codewars** — everyone stayed
  «thinking» and the counter stuck at 0. Submissions (including failed ones) and anti-cheat flags now reach the
  teacher panel. The fix counter also shows how many students tried.
- **Checkpoint works as expected**:
  - progress counts words and symbols, not whole lines — one typo costs a word, a half-typed line counts partly;
  - the «Checkpoint» button in the panel takes the file you last worked in (it used to send an empty reference
    when the panel had focus), warns if there is no file, and tells you which file became the reference;
  - each student's lesson file follows the teacher's file name (a new lesson, another folder, style.css) and
    switches to the file the student is actually typing in;
  - an empty reference no longer marks everyone done.
- **Hints are easy to find**: hover any line of a student's code for «💬 Hint on line N», plus a hint line above
  the code. In games, click a line number in a student's code to send a hint on that line.
- Waiting states show a small thinking orb (AI generation, long code checks, «waiting for others», no students
  yet), and the AI generation card gets a quiet beam while it works.

## 0.4.0

- **Clear store page**: what CodeArena solves, a 2-minute start, and how to use each feature with screenshots — including a step-by-step checkpoint example.
- **Looks native to VS Code**: buttons, focus, toggles, progress and links take the colours of your VS Code theme
  instead of a fixed violet. Flat logo, no blurred glow, sentence case labels in the panel (the sidebar keeps VS Code's
  own uppercase style), fewer font sizes, calmer weights and motion outside the games. Games keep their colours.
- **Task bank: 737 tasks** (was 469). New basic level for **Python** and **Dart** (quiz, tug, find the bug,
  Codewars — 92 tasks each), new hard level for **HTML/CSS** (specificity, box model, flex, grid,
  positioning, media queries, CSS variables, forms and accessibility — 84 tasks). In the bank, sets go
  basic → medium → hard.
- Load test (`npm run load -w codearena`): a teacher, the teacher's phone and 30 students through a lesson
  and every game — on the live server all answers arrive, ~140 ms typical delay, no errors (also checked with 45).

## 0.3.0

- **Watch from your phone**: the teacher panel has a «From phone» button with a QR code. A simple,
  large page shows who is writing, who is done and who is stuck, with progress; tap a student to see
  their code live (in Codewars also the submitted solution and tests passed). During a game: timer and
  answers. View only. The teacher can step out of the room and keep an eye on the class.
- **Hints on a line**: looking at a student's code (in VS Code — the 💬 button, or on the phone — tap a line),
  the teacher writes a short hint. The student sees that line highlighted with the hint next to it and a
  notification. When the student fixes the line, the hint disappears. The student's code is never changed.
- Clicking the status bar icon now opens its small menu too (it used to open the sidebar —
  the CodeArena icon on the left already does that).
- Fixed: the server logged an error when a student disconnected after the room was closed.

## 0.2.1

- **Status bar icon** at the bottom right, next to Copilot: hover it for a small popup —
  students pick Done / Still writing / Lost or ask «Explain again», the teacher sees the class summary
  and can show their file or start the next step. Clicking the icon opens the CodeArena sidebar.

## 0.2.0

- **Task bank: 469 tasks** (was 146). New medium-level sets for HTML/CSS and JavaScript,
  and new **Python** and **Dart** sets for every game — quiz, tug of war, find the bug, Codewars.
  Medium questions have a catch: «what will this print?», references vs copies, edge cases.
- **Dart code tasks run**: Codewars and «fix the bug» in Dart are checked on the student's computer
  (needs the Dart SDK or Flutter), like Python.
- Multi-line code in questions is shown as a code block.
- Fixed: the Codewars screen showed «JavaScript» for HTML, CSS and Dart tasks.

## 0.1.2

- Fixed: the «AI» dialog went blank after picking a game, language or difficulty.
- Links («Get a free key», «How to install Python») now open in your browser through VS Code.
- Every screen and dialog is now clicked through automatically in a real VS Code before each release.

## 0.1.1

- Fixed: the teacher panel went blank after choosing a game (also when editing tasks) in VS Code.
- A UI error now shows a message with a «Back» button instead of an empty screen, and is logged to Output → CodeArena.

## 0.1.0 — first public preview

- **Lesson mode** (default): students mark «Done / Still writing / Lost», anonymous «Explain again»;
  the teacher shows one file read-only, sets checkpoints and sees every student's progress.
- **Games** on top of the lesson: Quiz, Tug of war, Codewars, Race, Find the bug.
- Tasks in HTML/CSS, JavaScript and Python; built-in task bank (≈150 tasks).
- **My tasks**: import JSON, text or Word, or paste text — tasks are sorted into games automatically.
- **AI tasks** with the teacher's own free Gemini key; code tasks are verified before the lesson.
- Anti-cheat for games (paste guard, focus tracking, AI extensions), live teacher table, CSV export.
- English and Russian interface.
