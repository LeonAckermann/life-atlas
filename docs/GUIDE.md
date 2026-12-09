# Life Atlas: the guide

What each part of Life Atlas shows and does, and how it works inside. To install it and pick your photos, see the [README](../README.md).

## What you see

Life Atlas opens on **Home**, which starts with a chat: ask about your life in
your own words ("show me the trips I took with Anna", "what was I up to in
2019?"), and the AI answers with the graph: it selects what you asked about,
shows only the kinds of dots you mentioned, and opens the photos.
Five things to ask, made from your own data, sit under the box; click one to
send it. In the graph the chat moves to the bottom of the window, so you can
keep refining what you see ("only 2019", "and who else was there?"). See
[Chat](#chat).

Scroll down for your life in chapters:

- **Pinned** (when you have pinned something): answers from the chat you kept,
  each with its question. Click one to open it again; × unpins it.
- A strip shows the places you lived in order and to scale, with a number for
  each stay. The ticks above it are your trips of more than a day.
- One card per stay (a chapter) shows three photos from its busiest photo days,
  its name if you gave it one, when and how long, the people most often in its
  photos, and its photos, trips and memories. A photo whose file has moved
  since the build is swapped for another one.
- **Your years**: a smaller card per year, the same way.
- **Poster** (next to "Your chapters"): your chapters on one A3 page, to print
  or save as a PDF. See [Poster](#poster).
- **On this day** shows a photo from today's date in each earlier year (or from
  this week, if none is from today). Click one to see it large, with that
  day's photos.
- **Latest memories** shows the memories you wrote or changed last.

Click a chapter (on its card or in the strip) or a year for its
[review](#review-your-life-or-the-story-of-a-selection): its story, with your memories. The
Review page shows the same chapters and years, with your numbers, records and
charts. The **Graph**, **Timeline**, **Globe** and **Review** buttons switch
views, and clicking the active one again goes back. **Home** (or the **Life
Atlas** title) goes back to the start. Settings › Display can make another view
open first.

The graph fills the window, in the style of Obsidian's graph view: a dark
canvas with dots and thin lines, and no boxes around anything. Under the hood,
each photo is tagged with its home, stay, city, trip, people, activities,
country and year. A selection is simply the list of tags a photo must have, every one of
them, photo by photo: Italy › Jonas shows only photos taken in Italy with
Jonas in them, never Jonas elsewhere.

Places come in two kinds:

- A **place lived** (a round dot) is the time you lived there, trips included.
  Bolzano › Lukas is every photo of Lukas from your year in Bolzano, also the
  ones from Utrecht and Berlin.
- A **city** (a triangle) is where a photo was taken: the place the build
  groups photos into (towns within 20 km count as one). City Bolzano › Lukas
  is only Lukas in Bolzano, also from visits after you moved away. Photos
  without a location have no city.

They combine: Bolzano (lived) › Utrecht (city) is the photos taken in
Utrecht during your Bolzano years.

- **Graph**: the places you lived as gray dots, sized by how long you lived
  there, with numbered arrows for each move. The first layout keeps the rough
  directions between places but squeezes distances, so Kyoto doesn't push
  Europe into a corner.
- **Main nodes** (top-right corner): choose what the graph is built
  around. The choices are **Places** (the default), **Cities**, **People**,
  **Activities**, **Trips**, **Countries** or **Years**.
  - Cities shows the 60 with the most photos. They are linked when they were
    on the same trip or day. The rest show up around a selection.
  - People and activities are linked when they happened on the same day or
    trip.
  - Trips are linked when the same people came along, and countries when one
    trip covered both.
  - Years sit in a row.
- **Click any dot to select it**, then keep clicking to narrow the selection.
  For example: Berlin › Food & drinks › Jonas › the Japan trip.
  - The selection runs along the top left, with how many photos and days it
    has and on how many trips they were (for a place you only visited: how
    many times you were there). The graph shows it as a trail
    leading to the dot in the middle. Around it is only what goes with the
    whole selection, sized by its number of matching photos.
  - The photo panel on the right shows exactly the matching photos.
  - To go back, click an earlier step, in the graph or at the top. × removes a
    single step, Escape removes the last one, and "← All …" starts over.
  - You can start anywhere: a person, a country or a year works as well as a
    place. Selecting Jonas shows the places, trips and activities you shared
    with him.
- **Show around …** (top-right corner): switches for which kinds of dots appear
  around a selection:
  - places lived (gray),
  - cities (gray triangles),
  - trips (orange),
  - people (aqua),
  - activities (violet),
  - countries (gray diamonds),
  - years (gray squares).

  Faint lines link the dots around that happened together.
  - On the graph's first page these are off by default. Turned on, each person or trip
    links to every home it belongs to, so people from several chapters of your
    life sit between those homes.
  - With another kind as main nodes (People, Years, Cities, …), the same
    switches show the other kinds around them: places lived around people,
    countries around years, and so on. Each dot ties to the up to 3 main dots
    it happened together with most (same trip or day). Zoomed far out, the
    main dots keep their names.
  - If you lived somewhere more than once, chips under the selection pick one
    stay or all of them.
- **Moving things**:
  - Drag a dot to move it. It stays where you drop it, and the rest settles
    around it. The browser remembers your start-page arrangement.
  - Scroll to zoom and drag the background to pan.
  - Hovering a dot fades everything it isn't connected to.
  - Double-click the background, or use the corner button, to fit the graph to
    the window. The corner button is dimmed while everything already fits,
    and lights up once you pan, zoom or drag.
- The toolbar keeps the same buttons in every view. The ones that don't apply
  (Fit in Timeline and Review, Graph settings outside the graph) are dimmed
  instead of hidden, so nothing moves when you switch.
- **Graph settings** (sliders icon): turn arrows, move numbers and labels on or off,
  and set node size, link thickness and the four forces (center, repel, link,
  distance). "Reset layout and settings" undoes your arrangement. The half-moon
  button switches between dark and light.
- **Photos**: the panel groups the photos by day. Click a photo to see it
  large, and use ← → to step through. Activities count where they were
  recognized in a photo, not for every photo from that day.
- **Record memories** (next to the selection, and at the top of its photo
  panel): write down what you remember about what's selected, with questions
  made from its photos to start with. See [Recording memories](#recording-memories).
- **Memories**: the photo panel shows your memories among the photos, by date.
  **All / Photos / Memories** at its top switches between both, only photos
  and only memories (the choice is kept in this browser). Click a memory's
  title, date or text to change them (saved as you type); hover it to add a
  dot (type its name), take one out (×), **Show its dots** (selects them) or
  **Delete** it. A dot that memories go with has a small sheet-of-paper mark,
  and its tooltip lists them. Settings › Memories lists all of them. See
  [Memories](#memories).
- **Timeline** (button in the corner): the other way to look at the same story.
  Four lanes share one time axis:
  - **Away**: every trip, as high as it went far from home (log scale, with
    lines at 100, 1,000 and 10,000 km). A short trip is a stem with a dot. Zoom
    in until a trip has room and it becomes an arc from its first day to its
    last. Names show wherever they fit, far and long trips first. Hover a trip
    for a photo from it, and click it to see all of them.
  - **Lived**: the step chart from the sketch, with one row per place and one
    numbered step per move. Stretches are labeled with their length.
  - **People**: the 5 people (Settings › Display changes the number) on the
    most days in the part of time you're looking at (and anyone you selected,
    at the top), with a tick for every day
    they're in your photos, including the faces you named. Zoom or pan and the
    rows change to whoever was around then. Hover a tick for the day and click it for those
    photos. Click a name to add that person to the selection, or take them out.
  - **Photos**: a strip of pictures from the time in view (from your selection,
    if you have one), and how many photos you took. Click a picture to open it.
  - Scroll to zoom, drag to pan, or use the − / + / All years buttons (keys:
    + − 0 and ← →). The axis goes from years to months to days as you zoom in.
    Click a stay, a place name or a year to zoom to it. A stay or place you
    click also becomes the selection.
  - Time isn't evenly spread. Months with few photos are squeezed (hatched,
    with one label like "2000–13"), so the busy years get the room.
  - Your selection stays lit: its place, its trips, the days its people are
    together in photos, and its share of the photos. Press the button again to
    go back to the graph.
  - The timeline zooms to your selection, from its first photo to its last:
    when you open it with something selected, and whenever the selection
    changes (from the graph, the globe, the chat or the timeline itself). With
    nothing selected it shows all years. In between, zooming and panning are
    yours.
- **Globe** (globe button): the same dots on a 3D globe drawn with lines, with
  land shown as faint dots where towns are. Homes and cities sit at their place. A trip,
  person, activity, country or year sits where most of its photos in the
  current selection were taken. Moves and links are arcs over the surface.
  - Drag to turn the globe (a flick keeps it turning for a moment), scroll to
    zoom, and double-click or use the corner button to fit.
  - Dots of nearby places make room for each other. A thin line then leads
    back to the real spot. Labels that don't fit fade out until you zoom in.
  - Clicking works as in the graph: it narrows the selection and opens the
    photos. The Main nodes switch works here too.
- Switching between the graph, Timeline, Globe and Review, or between main
  nodes, cross-fades instead of jumping (not when your system asks for
  reduced motion).
- **Replay** (the bar under the globe): plays a year day by day. The globe
  flies to wherever your photos were taken that day and zooms in. Two or three
  of that day's photos float up above the spot, a group at a time, large
  (about a third of the window) and in their own shape. A thin trace follows
  your path through the year.
  - Only days with photos are played, and busy days stay on screen longer, so
    a year takes about 2–3 minutes at 1×. Long jumps (a move abroad) take a
    moment longer, so you can see the flight.
  - **What it replays is your selection.** Select Jonas first, and you see only
    the days with Jonas. Select Berlin › Food & drinks, and you get your meals
    in Berlin.
  - **A trip replays on its own days.** When the selection spans three months
    or less (a trip, a summer), the strip covers just those days instead of
    the whole year. **▶ Replay** next to a selected trip (in the header, or at
    the bottom of a short review) opens the globe and starts playing; so does
    asking the chat to "replay my trip to Japan".
  - **Main nodes decide which dots light up.** With Places, the home you lived
    in that day; with People, the people in that day's photos. The switches
    under "Show around …" add trips, people or activities, and you can flip
    them while it plays. Dots you've already seen stay faint, and moves
    appear once they have happened.
  - The strip in the bar shows every photo day of the year. Taller bars mean
    more photos. Click or drag on it to jump. The menu picks the year, or
    "All years" for your whole life (long: try 4×). The 1× button changes the
    speed (1×, 2×, 4×, ½×).
  - Keys: Space plays or pauses, ← → step a day, Esc ends the replay and
    shows the whole globe again. Dragging or zooming the globe pauses it.
  - Click a floating photo to see it large.
- **Review** (the **Review** button, **Review ›** next to the selection, or a
  chapter or year card on Home): with nothing selected, your whole life in
  numbers, records, chapters and years; with a selection, its story on one
  page. See [Review](#review-your-life-or-the-story-of-a-selection).
- **Chat** (speech-bubble button): shows or hides the chat at the bottom of the
  graph, timeline, globe and review. Ask about what you see, refine it, or tell
  the AI what Life Atlas got wrong. See [Chat](#chat).

The browser's Back button works. Escape closes a photo, then the photo panel,
then the last step of the selection. The address keeps the view and the
selection, so you can bookmark one.

### Review: your life, or the story of a selection

**Your life in review.** With nothing selected, the **Review** button shows
your whole life:

- At the top: how many years your photos cover, **Print your story as a
  book** (below), then tiles for places lived, trips, countries, days away,
  people and days with photos.
- **Records**: the longest trip, the farthest from home, the most visited
  place, the longest time at one home, the busiest photo day, the longest
  run of days with photos and the longest stretch without, the year with the
  most time away and with the most countries, the person you're in photos
  with most and the one you've known longest, your favourite month to
  travel, and the distance you covered on trips. Click a record for its own
  review (the busiest day opens that day's photos).
- **Your chapters** and **Your years**: the same strip and cards as on Home.
  Click one for its review.
- **Charts**: photos and days away per year, trips by the month they
  started, photos by weekday, time in each place you lived, and the top
  countries, people and activities. Hover a bar for its numbers, click it for
  its review, or switch a chart to **Table** for all its numbers.
- **How much of each continent**: how many of a continent's countries and
  territories you have photos in ("Europe 11 / 54"), with their names.
  The list of countries comes from GeoNames (`web/countries.js`).
- **People over the chapters**: your most photographed people, one row
  each, against the places you lived: the darker a cell, the more days
  together there. Click a cell for the review of that chapter with that
  person ("Leipzig › Jonas").
- Days away count every day of a trip, from its first photo to its last.
  Distances are straight lines from the place you lived then, there and
  back, so the total is a lower bound.

**The story of a selection.** Select anything (a year, a chapter, a trip, a person, or a mix such as 2023 ›
Anna) and click **Review ›** next to it, or the **Review** button. The page
tells its story:

- What it covers (dates, how long, photos and days), and where you lived then.
  **← Your life in review** above the title goes back to your whole life.
- For a chapter: its name and a few sentences in your own words, written right
  there (with follow-up questions turned on, the AI can suggest names and draft
  the sentences from your memories).
- Tiles for photos, days away (and trips), places, countries and people, each
  with how many were new.
- **Your memories** of it, oldest first, and **Record memories** to add one.
  **Show with its photos** opens a memory in the photo panel.
- A dozen photos spread over the time, then the photo days month by month (or
  year by year, for a long selection).
- The trips, each with a photo, its dates, how far it went and who came.
  Click one for its photos.
- **Where** and **Who was there**: the top places and people. Click one to
  narrow the review ("2023 › Anna").
- **Firsts**: countries and places you saw for the first time, and people in
  your photos for the first time. A first counts when the first day ever falls
  inside the selection: in Anna's review, a country is new if you first went
  there with her.
- **Moments**: the busiest photo day, the longest trip, the farthest from home
  and the quietest stretch.
- What you did (activities), and links to see the same selection in the graph,
  the timeline or on the globe.

Ask the chat for "my 2023 in review" or "tell me about my time in Innsbruck"
to get there directly.

**Print your story as a book** (at the top of your life's review): a title
page, the contents, then each chapter with its name, a few photos, your
sentences about it and every memory from that time, by date. It prints on A4,
a new page per chapter; pick "Save as PDF" in the print dialog for a file to
send to the family.

### Poster

**Poster** (next to "Your chapters", on Home and in Review) shows
your chapters on one A3 landscape page: the years, a strip of the places you
lived with every trip as an arc (as high as it went far, the farthest
labeled), a card per chapter (when, how long, with whom, trips and the
countries they went to), your records, top countries with how much of each
continent, and top people. **Print or save as PDF** opens the browser's print
dialog; pick "Save as PDF" there for a file. It uses fixed light colors, so it
prints the same in dark mode. Esc or **Close** goes back.

### Recording memories

Select something anywhere (in the graph, the timeline, the globe or a review):
a place you lived, a trip, a person, a city, a country, a year, or a mix such
as Berlin › Mom. Click **Record memories** next to it, or at the top of its
photo panel (a trip clicked on the timeline opens one too). A writing box
opens above the photos:

- The dots the memory will be linked to. Take one out (×), or link someone or
  something else (**+ Link a person, place…**, type a name).
- A question to start with, made on this computer from the photos, so it needs
  no internet and no AI. For a chapter: why you moved there, a normal day,
  where you lived, who was new, the longest trips, a place you kept going back
  to, the busiest photo day, weeks without photos, "Who took this photo?", and
  what that time meant to you. For a trip: what you remember, why you went (or
  kept going back), who came, a busy day. For a person: how you met (with the
  date and place of your first photo together), a trip together, a moment to
  keep, how it changed or what happened after your last photo together. For a
  mix: "What did you and Mom do in Berlin?". A year, a city, a country and a
  day have their own. ‹ › steps through them (answered ones are left out), or
  **Write without a question**.
- Type, or **Speak** (see below). **When** is the memory's date: the
  question's, or the first day in the panel; change it if you like.
  **Save memory** (or ⌘ Enter) saves it and goes on to the next question.

A memory shows among the photos (by date), on its dots (a small sheet of paper
and the tooltip), in Review, and in the book. What you've typed and not saved
yet stays with its selection while the page is open; select something else
with the box open and the text comes along, linked to the new selection.

**Speak instead of typing** (on a Mac). **Speak** records and the Mac writes it down, on
this computer: the recording goes to `serve.py`, which hands it to a small
helper (`tools/speech_tool.swift`, using Apple's speech recognition with
on-device recognition required) and deletes it right after. Nothing is sent to
Apple's servers. It needs Dictation turned on (System Settings › Keyboard ›
Dictation) and a dictation language downloaded there; the language list in the
box shows the ones this Mac can do on its own. The first time, macOS asks
whether "Life Atlas dictation" may use Speech Recognition, and the browser asks
for the microphone. Up to three minutes at a time. If dictation isn't
available, the Mac's own dictation works in the box too: press the 🌐 (Fn) key
twice. On Windows and Linux there's no Speak button; Windows' own dictation
(⊞ Win + H) types into the box.

**Follow-up questions from the AI (optional).** **More questions from Qwen…**
(or **…from Claude**, whichever model Settings › AI & privacy picks) in the box
explains what it does and asks first. Only after you turn it on can the AI
ask a follow-up question about what you're recording about, and (in a
chapter's review) suggest names and draft its sentences from your memories.
For that it reads what you're recording about (its place and dates, its longer
trips, the names of the people most in its photos) and the memories you wrote
about it; never your photos or recordings. With a model on this computer,
nothing leaves it. With Claude or ChatGPT it goes over the internet; with Settings ›
AI & privacy › "Send people's names" off, the names it knows from your photos go as
"Person 1", "Person 2". Switching to a model on the internet turns these questions
off until you allow them again. With the chat turned off, the AI isn't asked at all.
**Turn off Qwen** (or **Claude**) turns it off again.

Chapter names and sentences are saved by `serve.py` in `story.json` (with the
book's title and the language you speak); memories are notes in `notes.json`
(see [Memories](#memories)). Builds don't read either file. A rebuild can move
a chapter's dates a little: a chapter finds its name again by its place and the
days in common.


## Settings

The gear button in the toolbar opens Settings. Changes to your data are saved
in `overrides.json` (the same file the chat writes) and applied by a rebuild a
couple of seconds after you make them. The page reloads with the new data when
you close Settings, or right away with **Show now**.

- **People**
  - **Hide** someone everywhere: the graph, the Timeline, the globe, captions
    and face naming. **Show again** brings them back.
  - **This is me**: you're left out of the people lists and dots (you're in
    almost every photo, so you'd top every list). Your photos still count.
  - **Rename or merge**: type a new name, or the name of someone already in the
    list to make the two one person. **Undo** takes it back.
  - **Face model**: strict, normal or loose, for how sure it must be before it
    tags a photo with someone you named. Tags follow right away.
- **Photos**
  - **Leave out screenshots**: PNG files and files named like screenshots.
  - **Leave out documents and whiteboards**: photos the on-device labels
    recognized as documents, whiteboards, handwriting, receipts or
    screenshots. Labels exist for a sample of each day's photos, so some stay.
  - **Ignore photos dated before** a year, for cameras with a wrong date (two
    photos from 1 January 2000 make it look like you lived somewhere since then).
  - **Hide photo**, in the photo viewer, leaves out one photo. It disappears
    from the panel at once and from the data when you close the photos.
    Settings › Photos shows how many you hid, and brings them all back.
- **Places & trips**
  - Per place: **Not a home**, **Rename**, **Merge into…** another place.
  - **Add a stay the photos missed**: a place and dates. A place with too few
    photos to be a home on its own is a home only on those dates.
  - **Corrections**: everything saved so far, the chat's included, each with
    **Remove**.
  - **Detecting homes and trips**: the four tuning numbers (see
    [Tuning](#tuning)), each with **Reset**.
- **Display** (kept in this browser): what opens first (Home, the graph,
  Timeline, globe or Review), the theme, and how many people rows the Timeline shows.
- **Memories**: every memory with its date and dots, newest first, with **Open**
  (selects its dots and shows the note among their photos) and **Delete**
  (asks once).
- **AI & privacy**: which model the chat uses (**On this computer**, the default,
  **Claude**, **ChatGPT**, or **Other server**), its API key and model name, and
  turn the chat off (it goes away from Home and the other views, and Home opens on
  your chapters). With a model on the internet you can also stop sending people's
  names: it then sees "Person 1", "Person 2"… and you still see the real names.

### Memories

Memories are kept as notes. A note has a title, your text, a date and the dots it's linked to: places you
lived (all of a place, or one stay), cities, trips, people, activities,
countries and years, up to 60. Without a title it's named after its first
line. Like a photo, a note goes with its dots and with what its date says: the
year, where you lived then and the trip you were on. So it shows wherever that
fits the selection: a note linked to Berlin and Mama, dated in June 2019,
shows for Berlin, for Mama, for Berlin › Mama and for 2019, but not for
Berlin › Jonas. A note you just wrote or changed stays in the panel until you
select something else. Notes from before notes had dates are dated at the
start of their stay or trip, else the day they were written.

Notes are saved in `notes.json` in the Life Atlas folder. They stay on this computer: builds don't read them, and
the chat can't see them. (The AI reads the memories about what you're
recording about only when you turn on its follow-up questions in the writing box.)

A rebuild renumbers places and stays and can rename a trip, so each linked dot
also keeps what finds it again: a place's position (the nearest place within
30 km, the same name counting as closer), a stay's dates, a trip's name or
dates, or a name. Renaming or merging someone in Settings › People moves them
in your notes too. A dot that can't be found anymore, say a trip that a new
setting split up, stays in the note, marked as not found, until you remove it.

## Chat

The chat is in the middle of Home, and at the bottom of the other views. By
default it runs on this computer: a small open model, Qwen3.5 4B (`qwen3.5:4b-q4_K_M`), in
[Ollama](https://ollama.com), so nothing you ask leaves the computer.
Settings › AI & privacy › **Chat model** switches it to Claude (Anthropic) or
ChatGPT (OpenAI) over the internet, which are sharper and quicker to answer but
need an API key and are billed by use, or to any other server that speaks the
OpenAI API (LM Studio, llama.cpp, vLLM, OpenRouter…). Below, "the AI" is
whichever one answers. It does two things.

**Ask and see.** Ask about your life: "show me my trips to Portugal", "who was
with me in Lyon?", "what was I up to in 2019?". The answer is one of the
views, not text, and the AI picks the one that fits the question: the graph
for who and what belong together, the timeline for when and how often ("when
did I last see Anna?", zoomed to it), the globe for where and how far, and
your life's review for totals and records ("how many countries have I been
to?", "what was my longest trip?", scrolled to that part). It selects the dots, opens their
photos, and shows only the kinds of dots you asked about. When you ask for a
number about one thing ("how many times was I in Utrecht?", "how many
trips with Anna?"), the AI counts first and says the answer in one line above
the view ("7 times, 2004 to 2024: 5 trips and 2 day trips"), with each visit
lit in the timeline. "The trips I
took with Anna" is Anna with her trips around her, and nothing else; "which
countries have I been to?" is all your countries. The conversation keeps one
line per answer ("Showing trips around Anna in the graph"); click it to show
that again. The AI writes only when the graph can't answer, or to ask which
one you mean. Then refine it from the bottom of the window: "only 2019", "and
the people?", "show it on the globe". The AI knows what is shown, so it builds
on that, in the view you're in unless you ask for another. Asking never
changes anything.

More ways to ask:

- **Firsts and lasts**: "when did I first meet Anna?", "the last time I was
  in Japan" zoom the timeline around that day, with the date above it.
- **Comparisons**: "2019 vs 2023", "did I see Anna or Lena more?" show two
  rows in the timeline's Compare lane (one color each), the second selection
  under the first in the header, and the result with numbers ("Anna: 56 days,
  Lena: 42"). The × next to it stops comparing.
- **Periods and gaps**: "what happened in spring 2021?" zooms the timeline to
  it with a short summary. When there are few photos, **Write a note about
  this time** opens that day's panel with a new note.
- **Reviews**: "my 2023 in review", "tell me about my time in Innsbruck" open
  the [review](#review-your-life-or-the-story-of-a-selection).
- **Replays**: "replay my trip to Japan" plays it on the globe, day by day.
- **Photos of something**: "photos of my dog in 2023" opens the selection's
  photos already searched for it (see [Activities](../README.md#activities-and-searching-photos-by-content)).
- **Pin** (the pin next to an answer) keeps it on Home under **Pinned**, with
  the question, to open again later.

- The kinds of dots the AI picks go with what it showed: the **Show around …**
  switches show its pick, and flipping one changes it for that view only. When
  you select something else yourself, your own switches come back (**Use mine
  now** does that at once), and the browser's Back button returns to the AI's.

- At the bottom, the conversation folds away (the arrow, or Esc) to leave the
  graph room, and comes back when you send something. The × hides the chat;
  the Chat button brings it back. When you switch views yourself, the
  conversation folds.
- **New conversation** starts over. The conversation stays while you move
  around and after a reload, in this browser tab.

**Fix.** Tell the AI what Life Atlas grouped wrongly. For example: "I never
lived in Innsbruck, I was only visiting",
"Mama and Mom are the same person" or "Brixen and near Merano are one
place". The AI looks at your timeline, checks what you said against it, saves
a correction to `overrides.json`, rebuilds, and tells you how your homes
changed. It changes something only when you say something is wrong. The page
then reloads with the new data, and the conversation carries on.

What it can fix:

- **Not a home**: a place counted as somewhere you lived, optionally only for
  some dates. The days go to the home before or after, or become trips.
- **A home**: a place you did live, for set dates.
- **Merge places**: two places that are really one.
- **Rename** a place or a person. Renaming a person into another name merges
  the two.
- **Hide a person**, for example yourself.
- **Tuning**: how strict it is about new homes (`move_cost`), the shortest
  home (`min_home_days`), how close photos must be to count as one place
  (`radius_km`), and how many photo-less days a trip may bridge
  (`max_trip_gap`).
- **Undo** any correction. Ask "what have I corrected?" to list them.

**Privacy.** With a model on this computer (the default), the chat never uses
the internet: what you type and what it looks up stay on this computer. With
Claude, ChatGPT or a server on the internet, the chat is the one part of Life
Atlas that uses the internet, and nothing is sent until you agree, the first
time you send something. What you type, and what the AI looks up to answer
(place names, dates, trip names, people's names, and the words for what is in
your photos when you search by content, like "dog"), is sent to that company's
API. Settings › AI & privacy turns the chat off altogether, or replaces
people's names with "Person 1", "Person 2"… before anything is sent. Your
photos, their locations, your notes and the files themselves are never sent.
On this computer, the conversation is kept only in `serve.py`'s memory and in
your browser tab.

**Setup.** The start script installs what the chat needs. Then:

- **On this computer** (the default): install [Ollama](https://ollama.com/download)
  (Mac, Windows or Linux), then click **Download model** above the chat (3.3 GB,
  once). Life Atlas starts Ollama when the chat needs it, and makes a copy of the
  model that can read the chat's long instructions (`life-atlas-qwen3.5-4b-q4-k-m`;
  it shares the model's file). On a 16 GB laptop the first question after Ollama
  starts takes about 20 seconds, later ones a few seconds (up to a minute when it
  needs several tries). It is less reliable than the big models: it may pick a
  different view than you meant, so say what you want ("on the globe", "as a
  review"). Another model from [ollama.com/search](https://ollama.com/search) that
  can call tools goes in Settings › AI & privacy › Model; bigger ones answer
  better but need more memory.
- **Claude**: paste an Anthropic API key (from
  [console.anthropic.com](https://console.anthropic.com/settings/keys)) in
  Settings › AI & privacy. Signing in with `ant auth login`, or setting
  `ANTHROPIC_API_KEY` before starting Life Atlas, works too. It uses Claude Opus
  5.5 (`claude-opus-5-5`) unless you name another model. An answer or a
  correction usually takes a few model calls.
- **ChatGPT**: paste an OpenAI API key (from
  [platform.openai.com](https://platform.openai.com/api-keys)), or set
  `OPENAI_API_KEY`. The model can be changed in the same place.
- **Other server**: its address (for example `http://localhost:1234/v1` for LM
  Studio), the model's name, and a key if it needs one. The model has to support
  tool calling, with a context of 16k tokens or more. A server on this computer
  or your home network counts as "on this computer" for privacy.

API keys are saved in your user folder (`~/.config/life-atlas/keys.json`, or
`%APPDATA%\life-atlas\keys.json` on Windows), readable only by you, never in the
Life Atlas folder.

To apply corrections, the chat runs the build again the way it last ran
(`data/last-build.json`). Asking works without it.

## How it works

| Step | What happens |
|---|---|
| Read | Takeout: each photo's JSON sidecar gives its time, location (`geoData`, or `geoDataExif` when that is 0,0) and `people`. Album copies are merged. Folders: EXIF date and GPS. Photos shot from a plane window (above 6 km) lose their location. |
| Places | Photo locations within 20 km of each other become one place. Places are named offline from GeoNames (`data/geonames`). Your locations are never sent to a web service. |
| Homes | A Viterbi pass over every calendar day. Each day photographed away from home costs 1, and moving home costs `--move-cost` (15). So a 2-week holiday stays a trip, and a few weeks at your parents' between two moves becomes its own chapter. |
| Trips | Runs of days photographed away from home, bridging up to 2 days without photos. Going from one away place to another by way of home starts a new trip. |
| Activities | Labels per day (Apple's Vision on a Mac, MobileNet elsewhere; when *Recognize activities* is on), plus altitude: photos at least 600 m above the town (and above 1000 m) count as *Skiing & snow* in Dec–Apr and *Hiking & mountains* otherwise. |

### Tuning

```bash
python3 pipeline/build.py takeout*.zip --move-cost 25      # be stricter about what counts as a new home
python3 pipeline/build.py takeout*.zip --radius-km 30      # merge nearby towns into one place
```

The same settings can live in `overrides.json` under `settings` (Settings ›
Places & trips writes them there). When you run the build yourself, a flag on
the command line wins over the file, and the file wins over the defaults. When
Settings or the chat rebuild, a saved setting replaces the flag you built with.

### Corrections: `overrides.json`

The chat writes this file for you. You can also copy `overrides.example.json`
to `overrides.json`, edit it, and run the build again:

- `not_home`: places that weren't a home, e.g. `{"place": "Innsbruck"}`.
  Add `from` and `to` (`YYYY-MM-DD`) to limit it to some dates.
- `homes`: a home for set dates, e.g.
  `{"place": "Edinburgh", "from": "2023-05-01", "to": "2023-12-20"}`. A place
  with too few photo-days to be a home by itself is one only on those dates.
- `merge_places`: e.g. `{"into": "Bolzano", "from": ["near Merano"]}`. The
  merged place keeps the name of `into`.
- `rename_places`: fix names, e.g. `"near Merano": "Brixen"`.
- `rename_people`: e.g. `"Mom": "Mama"`. If the new name already exists, the
  two people become one.
- `hide_people`: leave out face groups you don't want.
- `me`: your own name. You're left out of the people lists; your photos count.
- `hide_photos`: single photos to leave out, as `"filename|size in bytes"`
  (lowercase), written by **Hide photo** in the viewer.
- `photos`: `{"screenshots": true, "documents": true, "before": "2001-01-01"}`
  to leave out screenshots, documents and whiteboards, and photos dated before
  a day.
- `faces`: `{"strictness": "strict"}` (or `normal`, `loose`) for face naming.
- `chat`: `{"enabled": false}` turns the chat off, `{"names": false}` sends
  "Person 1", "Person 2"… instead of names.
- `day_labels`: add activities by date, e.g. `"2021-12-11": ["University"]`.
- `settings`: `move_cost`, `min_home_days`, `radius_km`, `max_trip_gap`.

Places can be given by name or with `lat` and `lon`. The chat saves both, so
a correction still finds its place after a rename or merge. If a correction
matches nothing, the build says so (`! overrides.json …`).

## Known limits

- It only knows where you were on days you took photos. Quiet stretches show
  up as gaps.
- Photos without GPS (location off, screenshots, saved or scanned pictures)
  take the place of the photos around them only when that's safe: a located
  photo within an hour, or located photos before and after (each within 6
  hours) in the same country. Otherwise they have no place, so they don't
  show up under a place or country. Google Photos may still show a place for
  them, estimated from your Location History, but Takeout usually doesn't
  export that. Trips made only of such photos are missing.
- Place names come from towns with 15,000+ people. Small places get the
  nearest bigger town (a village near Innsbruck shows up as "near Innsbruck"), and remote islands get
  coordinates. Put GeoNames' `cities1000.txt` (about 9 MB) in `data/geonames`
  for village-level names. The build picks it up automatically.
- Photos whose EXIF has no time zone offset (many older cameras) get an
  approximate time. That is fine for days, not for hours.
- Apple Photos libraries can only be read on a Mac, and dictation only works
  there. Everything else runs on Windows, macOS and Linux. On a Mac with
  Apple's developer tools, photos are read with Apple's ImageIO and labeled
  with Vision; elsewhere with Pillow and a small MobileNet model, which knows
  fewer things (1,000 kinds of objects and scenes).
- `.tgz` Takeout exports carry no pictures the viewer can read. Use the
  `.zip` export or an extracted folder.
- Videos are left out of the viewer.
- The globe's coastlines come from Natural Earth's 1:110m map
  (`data/geo/ne_110m_coastline.geojson`, public domain), so they're coarse
  when you zoom in close. The land dots come from GeoNames towns, so empty
  land (deserts, the far north) has none. After changing either file, run
  `python3 pipeline/world.py`. Without the coastline file, the globe shows
  only the dots.
