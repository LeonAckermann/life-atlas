# Life Atlas

Life Atlas turns your photos into a map of your life. It shows where you lived, the trips you took from each home,
who you were with and what you did. It works from each photo's date and location, the names of people in it, and
what the photo shows. You can ask about it in a chat ("who was with me in Lisbon?", "my 2023 in review"), fix what
it got wrong, and write down memories.

Everything runs on your own computer. Your photos are read where they are and never uploaded.

- **Photos from anywhere:** a folder on Windows, macOS or Linux (an external drive, a NAS, OneDrive, Dropbox…), an
  **Apple Photos** library on a Mac, or a **Google Photos** export (Takeout). You can mix them.
- **Little setup:** double-click a start script, then pick your photos in the browser.
- **Any AI for the chat:** a free model that runs on your computer (through [Ollama](https://ollama.com)),
  **Claude**, **ChatGPT**, or any server that speaks the OpenAI API (LM Studio, llama.cpp, vLLM, OpenRouter…).
  You can also turn the chat off.

## See it first

[![Life Atlas replaying a trip on the globe, with that day's photos](docs/media/tour.jpg)](https://leonackermann.github.io/life-atlas/)

**[The website](https://leonackermann.github.io/life-atlas/)** shows what Life Atlas does, with
**[a demo you can play](https://leonackermann.github.io/life-atlas/demo/?tour=auto)**: the real app on a made-up
life with made-up photos, and a two-minute tour that plays by itself. Stop it at any point and look around yourself.
Or **[watch the tour as a video](https://leonackermann.github.io/life-atlas/media/tour.mp4)** (2 min).

## Start

You need **Python 3.10 or newer**. On Windows and macOS, get it from
[python.org](https://www.python.org/downloads/); on Windows, tick *Add python.exe to PATH* while installing. Linux
usually has it already.

1. **Download Life Atlas:** *Code › Download ZIP* on this page, then unzip it. Or use
   `git clone https://github.com/LeonAckermann/life-atlas`.
2. **Start it:**
   - **Windows:** double-click `start.bat`.
   - **macOS:** double-click `start.command`. If macOS says it can't check the file, right-click it, choose
     **Open**, then **Open** again. You only need to do this once.
   - **Linux:** run `./start.sh` in a terminal.

   The first start sets everything up inside the Life Atlas folder, which takes a few minutes. It creates a
   Python environment (`.venv`) with the packages in [requirements.txt](requirements.txt), and downloads town
   names from GeoNames and small image models (about 60 MB). Later starts take a second.
3. **Pick your photos.** Life Atlas opens in your browser at <http://localhost:8765> and asks where your photos
   are. Choose a folder, your Photos library or a Takeout export, or try the demo first. Then click **Build my
   atlas**. For tens of thousands of photos, the first build takes a few minutes.

Keep the terminal window open while you use Life Atlas, and close it to stop. To come back later, run the start
script again.

To change which photos it reads, go to **Settings › Photos › Change photos…**.

## Where your photos can be

### A folder

You can pick any folder, including an external drive, a network drive, or a synced folder like OneDrive, Dropbox
or iCloud Drive. Subfolders are read too, and you can add several folders.

- Life Atlas reads each photo's capture date and GPS position from its EXIF data. It handles JPEG, HEIC (iPhone),
  PNG, WebP, TIFF, and the date and place of most RAW files.
- Hidden folders are skipped, along with the Recycle Bin and NAS thumbnail folders.
- Photos without a location take their place from the photos taken around the same time.
- A folder has no names of people. To get the People view, add your Apple Photos library or a Google Takeout export,
  or name faces in the photo viewer (see [People](#people-in-photos)).

### Apple Photos (on a Mac)

Life Atlas reads your library directly. That includes capture times with their time zone, locations (including the
ones you corrected in Photos) and the **names from the People album**. The library is never changed, and Photos can
stay open.

macOS protects the Photos library. The setup screen shows you how to allow access: in **System Settings › Privacy &
Security › Full Disk Access**, turn on **Terminal** (the app the start script runs in). Then quit Terminal and start
Life Atlas again. Photos that are only in iCloud ("Optimize Mac Storage") use the preview Photos keeps on the Mac, if
there is one.

### Google Photos (Takeout)

1. **Name the people first.** In Google Photos, open *Search › People* and name the faces that matter. The export
   only includes names you set.
2. **Export your photos.** At [takeout.google.com](https://takeout.google.com), click *Deselect all*, tick *Google
   Photos*, then choose *Export once*, `.zip` and 50 GB. Google emails you when the export is ready, which can take
   hours.
3. **Download every part into one folder,** for example *Downloads*. A big library comes in several zips
   (`takeout-…-001.zip`, `-002.zip`, …). You don't need to unzip them.
4. In Life Atlas, choose **Google Photos**, open that folder and click **Add all … .zip files**.

Leave the zips where they are, because the photo viewer reads pictures straight out of them. If you move them, pick
them again under *Change photos*.

## The chat: which AI

Pick the model in **Settings › AI & privacy**:

| Choice | Privacy | Setup | Cost |
|---|---|---|---|
| **On this computer** (default) | Nothing leaves your computer | Install [Ollama](https://ollama.com/download), then click **Download model** in the chat (3.3 GB, once) | Free |
| **Claude** | Your messages, and what the AI looks up to answer, go to Anthropic | Paste an API key from [console.anthropic.com](https://console.anthropic.com/settings/keys), or sign in with `ant auth login` | Billed per use |
| **ChatGPT** | They go to OpenAI | Paste an API key from [platform.openai.com](https://platform.openai.com/api-keys) | Billed per use |
| **Other server** | Depends on the server. A server on your computer or home network counts as on this computer | Its address, model name and, if it needs one, a key | Depends |

The local model is smaller, so it's slower and more often wrong than Claude or ChatGPT. You can pick any
[Ollama model](https://ollama.com/search) that supports tools. For **Other server**, the model needs tool calling and
a context window of at least 16k tokens. Example addresses:

- LM Studio: `http://localhost:1234/v1`
- llama.cpp: `http://localhost:8080/v1`
- OpenRouter: `https://openrouter.ai/api/v1`

Before you send anything to a model on the internet, Life Atlas asks for your consent. It never sends your photos or
notes. **Send people's names** can replace names with "Person 1", "Person 2"… Life Atlas saves API keys in your user
folder, readable only by you: `~/.config/life-atlas/keys.json`, or `%APPDATA%\life-atlas\keys.json` on Windows.
Environment variables work too: `ANTHROPIC_API_KEY` and `OPENAI_API_KEY`.

## What else it does

- **Graph, Timeline, Globe and Review:** your homes, trips, people and activities, and how they connect.
- **Photo viewer:** previews made on demand from your originals, which are never changed.
- **Corrections:** "I never lived there", "these two places are one", "Mom and Mama are the same person". You can
  make them in Settings or by telling the chat. Life Atlas saves them in `overrides.json` and rebuilds.
- **Memories and your story:** notes on any place, trip or person, chapter names, an interview mode, and a
  printable poster. Dictation works on a Mac.

[docs/GUIDE.md](docs/GUIDE.md) describes every view and setting, and how it works inside.

### Activities and searching photos by content

When **Recognize activities** is on in the setup screen, Life Atlas looks at up to 4 photos per day on your computer.
It sorts them into activities: skiing, hiking, beach, boats, nature, city, food, parties, concerts, sports, study &
work, travelling. The same labels let you search the photo
viewer for "dog" or "birthday cake". On a Mac with Apple's developer tools, Apple's Vision does the labeling.
Elsewhere, a small MobileNet model does it with OpenCV.

### People in photos

Open a photo, click a face and give it a name. A face model on your computer then finds the same person in your other
photos. It uses YuNet and SFace from the OpenCV model zoo and runs in the background at low priority. Naming someone
on 3–5 photos finds most of the rest.

## Privacy

- Life Atlas only listens on `127.0.0.1`, so other computers can't connect to it. It also refuses requests from other
  websites.
- Photos are read in place. Place names come from an offline GeoNames file, so Life Atlas never sends your locations
  anywhere.
- These files hold your data: `web/data.js`, `web/photos.js`, `data/`, `overrides.json`, `notes.json` and
  `story.json`. [.gitignore](.gitignore) keeps them out of git.
- The only things that ever go online are the downloads on the first start (Python packages, GeoNames, models), the
  local model's download if you click it, and your chat messages, if you pick a model on the internet.

## Troubleshooting

- **"Python 3.10 or newer is needed":** install it from [python.org](https://www.python.org/downloads/) and start
  again. On Debian or Ubuntu, also run `sudo apt install python3-venv`.
- **Port 8765 is taken:** run `python3 launch.py --port 8766` (on Windows, `py launch.py --port 8766`).
- **A package didn't install:** Life Atlas still starts, and it tells you which feature is off. It tries again on the
  next start. To reinstall everything, delete the `.venv` folder.
- **Photos are missing:** photos without a date are skipped. Only photos with a location appear on the map. Life
  Atlas only knows where you were on days you took photos.
- **Apple Photos says no access:** see [Apple Photos](#apple-photos-on-a-mac). Full Disk Access only takes effect
  after you quit Terminal and start it again.

## From the command line

The start scripts run `launch.py`, which sets up `.venv` and runs `serve.py`. You can also build from a terminal:

```bash
.venv/bin/python pipeline/build.py --photos ~/Pictures --labels            # a folder (repeat --photos for more)
.venv/bin/python pipeline/build.py --apple-photos --labels                 # Apple Photos (Mac)
.venv/bin/python pipeline/build.py ~/Downloads/takeout-*.zip --labels      # Google Takeout
.venv/bin/python pipeline/build.py demo/takeout-demo.zip --demo --day-labels demo/demo-labels.json
.venv/bin/python serve.py --open
```

On Windows, use `.venv\Scripts\python.exe` instead of `.venv/bin/python`. For tuning flags (`--move-cost`,
`--radius-km`, …) and the format of `overrides.json`, see the [guide](docs/GUIDE.md#how-it-works).

### The website and the online demo

After building the demo (the last build command above), `demo/build_site.py` writes the website to `site/`, as
plain files for any web host: the page about Life Atlas (`demo/landing/`), the app on the demo data with its
guided tour in `site/demo/`, and the video and clips in `site/media/`. GitHub Pages publishes it on every push to
`main` (`.github/workflows/pages.yml`). It only accepts a demo build, so your own photos never end up there.

To change the tour, edit `demo/tour/tour.js` (the steps and captions) and `demo/tour/answers.json` (the chat's
answers). `demo/record_tour.py` records it again as `docs/media/tour.mp4`, and cuts the website's clips
(`--clips`, see its help).

## Files

```
launch.py, start.*   setup and start (venv, packages, downloads), then serve.py
serve.py             local server: the page, photo previews, chat, settings, setup (127.0.0.1 only)
setup_api.py         the setup screen: folder browser, Apple Photos access, first build
chat.py, llm.py      the chat agent; llm.py adds ChatGPT and OpenAI-compatible servers, and stores API keys
settings.py          Settings › … changes to overrides.json, and the rebuild
notes.py, story.py   your memories (notes.json) and story (story.json)
speech.py            dictation on a Mac (Apple's on-device speech recognition)
pipeline/            build.py (the build) · imaging.py (read photos: Pillow, or ImageIO on a Mac)
                     photofolder.py · applephotos.py · takeout.py (sources) · labels.py (activities)
                     places.py · analyze.py (homes, trips, people) · faces.py · photoindex.py · assets.py (downloads)
tools/               Swift helpers for macOS (ImageIO/Vision, dictation), compiled on first use if Xcode tools exist
web/                 the page: index.html · app.js · setup.js · style.css (data.js and photos.js are yours)
demo/                make_demo_takeout.py: the made-up demo life · build_site.py: the website
                     landing/: the page about Life Atlas · tour/: the demo's tour · record_tour.py: video, clips
```

## Credits

- Place names: [GeoNames](https://www.geonames.org) (CC BY 4.0), downloaded on the first start.
- Coastlines: [Natural Earth](https://www.naturalearthdata.com) (public domain).
- Face and image models: [OpenCV model zoo](https://github.com/opencv/opencv_zoo) (YuNet, SFace and MobileNetV2;
  see each model's license there).
- License: [MIT](LICENSE).
