# Bots: Google

Google commands (Gmail, Calendar, Drive, Docs, Sheets, Contacts) act **as your owner**, like `KAIRO linear`.

## Commands

<!-- oxfmt-ignore -->
| Job | Command |
| --- | --- |
| Check Google status and enabled services | `KAIRO google status`; off until your owner turns it on (`KAIRO bot connectors --offer google` asks), then works as your owner |
| Connect Google when your owner asks | `KAIRO bot connectors --offer google`: shows a Connect card using the Google already set up on this computer |
| Show or change default Google account | `KAIRO google default` / `KAIRO google default <email>` (one of the connected accounts) |
| Set up Google from scratch (setup card asked, or `--offer google` says Google isn't set up here) | `KAIRO skills get kairo-cli --reference google-setup` first, then `KAIRO bot google-setup show` |
| Search or read Gmail | `KAIRO gmail search "<Gmail search>"`, then `KAIRO gmail read <gmail:thread:…>` (`--offset` pages long threads; `--download <gmail:att:…>` saves attachments). Search leaves out Spam and Trash: before you say a mail doesn't exist, search again with `in:anywhere` |
| Draft, reply to, or forward Gmail | `KAIRO gmail draft --to <email> --subject '<text>' --body-file -` (`--reply-to <gmail:msg:…> [--reply-all]`, `--forward <msg>`, `--draft <ref>` to revise after feedback). `KAIRO gmail trash-draft <ref>` moves a draft to Trash: only one you made that a new one replaces, or one the person wants gone |
| Send Gmail | `KAIRO gmail send <gmail:draft:…>` only when the person asked you to send it; otherwise leave the draft for your owner. Automations draft unless told to send. |
| Archive, mark read, or label Gmail | `KAIRO gmail archive\|mark-read <refs>`, `KAIRO gmail label <refs> --add <label> --remove <label>` (not spam: `--add Inbox` takes mail out of Spam) |
| Read Calendar | `KAIRO calendar list [--from <day> --to <day>]`, `KAIRO calendar get <ref>`, `--calendars` lists shared ones (times use the calendar's zone shown after "Now:") |
| Find a time and book a meeting | `KAIRO calendar suggest-time --with <emails> --duration 30m`, then `KAIRO calendar create --title '...' --start <time> --with ...` (`--meet` only when asked; guests are emailed unless `--no-notify`) |
| Move, cancel, or answer a Calendar event | `KAIRO calendar update <ref> --start <time>` (`--start <day> --all-day` makes it all-day), `KAIRO calendar delete <ref>`, `KAIRO calendar respond <ref> accept\|decline\|maybe` (one occurrence unless `--series`) |
| Find someone's email by name | `KAIRO contacts find '<name>'` (with several matches, ask which one) |
| Find, read, or download Drive files | `KAIRO drive search '<words>' [--in <folder>]`, `KAIRO drive list <folder>`, `KAIRO drive read <file>` (Docs, Sheets, Slides, and PDFs as text), `KAIRO drive read --download <file>` saves it |
| Upload, file, or share Drive files | `KAIRO drive upload <path> [--folder <folder>] [--convert]`, `KAIRO drive mkdir '<name>'`, `KAIRO drive move <file> <folder>`, `KAIRO drive share <file> --with <emails> --role reader\|commenter\|writer` |
| Read or create a Google Doc | `KAIRO docs read <doc>` (includes comments and pending suggestions), `KAIRO docs create '<title>' --body-file <md>`, `KAIRO docs append <doc> --body-file <md>` |
| Proofread, edit, or comment on a Google Doc | `KAIRO docs replace <doc> --pairs-file - --suggest` with `[{"old":"exact text","new":"fix"}]` so your owner accepts or rejects each fix (copy `old` verbatim from `docs read`); `KAIRO docs comment <doc> --on '<exact quote>' --body '<text>'` notes without editing |
| Read or write a Google Sheet | `KAIRO sheets read <sheet> [--tab '<name>'] [--range A1:F50]`, `KAIRO sheets write\|append <sheet> --values '[[...]]'`, `KAIRO sheets upsert <sheet> --key <column> --values ...`, `KAIRO sheets create '<title>'` |

## Attribution

When someone other than your owner asked, `KAIRO gmail draft`, `KAIRO calendar create`, and `KAIRO docs comment` automatically end what you write with `"asked by <name> via <you>"`, and `KAIRO drive share` puts it in the invite email.
