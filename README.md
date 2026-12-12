# Virtual Whiteboard Using Hand Gestures

A real-time, touchless digital drawing and note-taking application powered by **Computer Vision**, **MediaPipe Hands**, and **OpenCV**. It transforms any standard webcam into an interactive, gesture-controlled smart canvas without requiring touchscreens, styluses, or specialized hardware.

---

## 🌟 Key Features

- **Touchless Hand Tracking & Ergonomics**:
  - 21 3D hand landmarks tracked in real time using Google MediaPipe Tasks API.
  - **Apple Vision Pro Pinch-to-Draw**: Relax your hand and simply pinch thumb and index finger together to draw, eliminating "gorilla arm" fatigue.
  - **3D Z-Depth Contact**: Pushing hand forward towards the camera touches a virtual glass plane, lifting hand hovers without leaving phantom tails.
- **Presenter Suite**:
  - **Laser Pointer** (`K`): Dynamic, glowing ruby laser trail that evaporates after 1.3 seconds, perfect for presentations and lectures without cluttering the board.
  - **Spotlight Mode** (`J`): Dims the screen by 75% with a smooth feathered circular aperture following your finger.
- **Designer Curated Color Palette**:
  - Replaced gaudy neon AI colors with an aesthetic, organic designer palette: Royal Indigo, Obsidian Black, Sage Forest, Warm Terracotta, Tuscan Gold, Nordic Slate, Berry Plum, and Chalk White.
- **Rich Drawing Suite**:
  - Tools: Freehand Pen, Translucent Highlighter, Eraser, Geometric Shapes (Line, Rectangle, Circle, Arrow), Laser Pointer, Spotlight.
  - Live Shape Ghost Previews: Real-time visual feedback while dragging shapes.
  - Brush Sizes: Fine (4px), Medium (8px), Bold (15px), Marker (26px).
- **Multi-Level Undo & Redo**: Full 25-step snapshot history stack; easily revert or replay any stroke.
- **Multiple Canvas Modes**:
  - **AR Camera Overlay**: Augmented reality mode drawing directly on top of your mirrored webcam video feed.
  - **Pure Whiteboard**: Crisp digital whiteboard with Picture-in-Picture (PiP) mini-camera in the corner.
  - **Dark Blackboard**: Slate chalkboard theme ideal for presentations and glowing sketches.
- **One-Click Export**: High-resolution **PNG**, **JPG**, and multi-format **PDF** note export.
- **Auditory & Visual Feedback**: Audio clicks and snap sounds via Windows `winsound` and the Web Audio API.

---

## 🖐️ Gesture Control Reference

| Gesture | Hand Posture | Action |
|---|---|---|
| **Draw / Write** | Index finger UP (or Pinch-to-draw mode) | Freehand writing or drawing geometric shapes |
| **Select / Hover** | Index & Middle fingers UP (✌️ Peace sign) | Move pointer across screen, hover over buttons to activate |
| **Pinch Click** | Touch Thumb tip and Index tip together (🤏) | Instantly clicks any hovered toolbar button |
| **Quick Eraser** | Open palm (🖐️) or 3+ fingers extended | Activates large circular eraser to wipe strokes |
| **Clear Canvas** | Hover over 'Clear' button or press `C` | Clears the canvas |

---

## ⌨️ Keyboard Shortcuts Reference

| Key | Function |
|---|---|
| `N` | Select **Neon Glow Ink** tool |
| `V` | Select **Laser Wand** decaying trail tool |
| `K` | Select **Laser Pointer** tool |
| `J` | Select **Spotlight** presenter mode |
| `T` | Toggle **Apple Vision Pro Pinch-to-Draw** mode |
| `Q` or `ESC` | Quit application |
| `Z` | Undo last stroke |
| `Y` | Redo stroke |
| `C` | Clear canvas |
| `S` | Save current notes as PNG image |
| `P` | Export current notes as PDF document |
| `M` | Cycle background mode (*AR Camera* ➔ *Whiteboard* ➔ *Blackboard*) |
| `D` | Select Freehand Pen tool |
| `H` | Select Highlighter tool |
| `E` | Select Eraser tool |
| `L` / `R` / `O` / `A` | Select Line / Rectangle / Circle / Arrow tool |
| `1` - `4` | Brush thickness (*Fine*, *Medium*, *Bold*, *Marker*) |

---

## 📁 Project Architecture

```
new/
├── config.py             # System configuration, color palette, dimensions, thresholds
├── hand_tracker.py       # MediaPipe HandLandmarker wrapper, gesture classifier, EMA smoother
├── canvas_engine.py      # Layered drawing engine, tools, shapes, undo/redo stack
├── ui_overlay.py         # Glassmorphic HUD, interactive buttons, dwell timer, PiP feed
├── exporter.py           # PNG/JPG image and PDF document exporter
├── main.py               # Main application loop and camera coordinator
├── test_system.py        # Automated test suite
├── requirements.txt      # Dependencies list
├── run.bat               # Windows batch launcher
├── run.ps1               # PowerShell launcher
├── models/               # Cached MediaPipe model weights (hand_landmarker.task)
└── saved_notes/          # Target folder for exported PNG and PDF notes
```

---

## 🚀 Getting Started

### 1. Prerequisites
- Python 3.8 or higher installed on Windows, macOS, or Linux.
- A functional standard webcam.

### 2. Installation
Install the necessary dependencies:
```bash
pip install -r requirements.txt
```

### 3. Launching the Application
Run via Python:
```bash
python main.py
```
Or simply double-click `run.bat` on Windows!

### 4. Running the Automated Tests
Verify all sub-systems and integrations:
```bash
python test_system.py
```

---

## 🌐 Web App Deployment (Zero Backend, 100% Client-Side)

AirScribe is also built as a modern, high-performance **Web Application** inside `web/` that runs directly in any modern web browser (Chrome, Edge, Firefox, Safari).

### Recognize shapes and handwriting

1. Write one English word or short line, or draw a shape with the Pen.
2. Choose **Recognize ink** in the toolbar or press **B**, then drag a box around the ink you want to check. Use the mouse or your drawing gesture.
3. Choose **Identify shape** or **Read handwriting**. You can edit and copy the recognized text. The original ink stays on the board.

Shape recognition checks for lines, triangles, rectangles (including squares), and circles or ovals. It works without a download. Handwriting uses [TrOCR](https://huggingface.co/Xenova/trocr-small-handwritten) in a browser worker. Only selected ink is processed, entirely on the device. The first read loads about 68 MB of model files plus 23 MB for the runtime. Closing the dialog cancels a pending read. If loading fails or stalls, the reader retries once and then offers **Retry handwriting**.

Serve the app over HTTP or HTTPS. To host the reader on the same site, run `python prepare_handwriting.py` before publishing `web/`. The script verifies the files against pinned SHA-256 hashes and skips existing verified downloads. The Render blueprint uses this build command. For a manually configured Render static site, set the build command to `python3 prepare_handwriting.py` and the publish directory to `web`. Without the bundle the browser loads the runtime and model from external hosts.

Run the ink preprocessing and shape checks with `node --test test_ink_recognition.js`.

### Why Deploy the Web Version?
- **Zero Server Costs**: Computer vision inference runs 100% client-side using WebAssembly and WebGL through `@mediapipe/hands`.
- **Zero Install**: Anyone with a link and a webcam can start drawing immediately without installing Python or dependencies.
- **Cross-Platform**: Works smoothly on Windows, Mac, Linux, Chromebooks, and tablets.

### Local Web Testing:
```bash
python serve_web.py
```
*(Or double-click `run_web.bat` — opens `http://localhost:8000/` automatically!)*

### 1-Click Deployment Options:

#### Option 1: Vercel (Recommended)
1. Push this repository to **GitHub**.
2. Go to [vercel.com](https://vercel.com) and import the repository.
3. Vercel automatically detects the root `vercel.json` configuration.
4. Click **Deploy** — your live link is generated in 30 seconds!

#### Option 2: Netlify
1. Push this repository to **GitHub**.
2. Go to [netlify.com](https://netlify.com) and click **Add new site** > **Import an existing project**.
3. It detects `netlify.toml` with `publish = "web"`.
4. Click **Deploy**.

#### Option 3: GitHub Pages (Free forever)
1. Push to GitHub.
2. In your GitHub repository, go to **Settings** > **Pages**.
3. Under **Build and deployment**, select **Deploy from a branch**.
4. Set branch to `main` and folder to `/web` (or root if files are copied).
5. Click **Save**.

---

## ⚙️ Technical Details

- **Hand Landmark Detection**: Uses MediaPipe Hand Landmarker model running on CPU with TensorFlow Lite XNNPACK acceleration.
- **Smoothing Algorithm**: Dynamic exponential moving average adjusting smoothing coefficient based on instantaneous fingertip velocity:
  $$\alpha = \min(0.95, \alpha_{\text{base}} + \frac{\Delta d}{120})$$
- **Canvas Rendering**: 4-channel BGRA matrix with OpenCV anti-aliasing (`cv2.LINE_AA`) for smooth stroke curves.
- **Export Engine**: Pillow RGB to PDF raster converter and OpenCV PNG compression pipeline.
