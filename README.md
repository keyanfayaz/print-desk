# Print Desk

A local web prototype for macOS. It organizes models, sliced plates, print priorities, and filament inventory. New installs start with an empty library and a simulated Bambu A1.

## Start

Use Node.js 24.12 or newer.

```sh
npm ci
npm run build
npm start
```

Open http://127.0.0.1:4173. Use `npm run dev` during development and reload the browser after editing. Data lives in `data/workshop.sqlite`. The environment variables `PRINT_DESK_PORT` and `PRINT_DESK_DB` select a different port or database.

In **Print queue**, choose **Review** to inspect a sliced plate and its recorded printer, nozzle, build plate, and filament. Pick the intended printer model and confirm the settings. **Open in Bambu Studio** requests that the Mac open the exact queued 3MF. Studio handles physical printer selection and the final start. If the Mac's desktop session cannot open Studio, use **Download**.

To try the simulated loop, add a spool under **Filament**, import a supported sliced 3MF, and add it to the queue. Open the job's review and choose **Simulate**. Assign the spool and mark the simulated job complete to see its usage in **Filament**.

## Structure

- `src/` contains the React and Vite client. It can be built as static assets for a future Tauri shell on macOS and iOS.
- `shared/contracts.ts` defines the types used by the client and gateway. `server/index.ts` serves the build and versioned HTTP API.
- `server/files.ts` inspects uploads and extracts bounded previews and slice estimates. Source models and sliced plates are distinct, and content hashes deduplicate identical imports.
- `server/store.ts` owns SQLite persistence and transitions. Jobs reference immutable file bytes. Completion and its spool deduction commit together, and a repeated completion records usage once.
- `server/printer.ts` provides the simulated printer adapter. A live adapter will need independent Bambu Cloud authentication, persisted dispatch intent, and reconciliation after an uncertain start.
- `server/studio.ts` verifies the queued file and validates a reviewed A1 or A1 mini setup before staging a private copy next to the database in `studio-handoff/`. An accepted macOS open request leaves the job queued. Printer status, hardware compatibility, and print submission are confirmed in Studio.

The prototype binds to loopback and has no remote access setup. Future device pairing, authenticated HTTPS, and native packaging can reuse the HTTP API. Bambu Cloud dispatch and Blender or Codex editing from the app remain future integrations.

STL and mesh-based 3MF files support an interactive 3D preview. Drag a library thumbnail on desktop, or open the full preview from the library or queue to rotate, zoom, and reset the view. The viewer uses neutral colors for inspecting geometry, including referenced Bambu 3MF components and their build transforms. It falls back to the thumbnail when the model cannot be rendered. Queueing supports Bambu 3MF slices with one plate, one material, and reported time and weight. Print and filament values in simulation are for demonstration.
