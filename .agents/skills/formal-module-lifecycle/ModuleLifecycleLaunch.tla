----------------------- MODULE ModuleLifecycleLaunch -----------------------
(***************************************************************************)
(* The launch, config edits and restarts, Ctrl+C and the shutdown.         *)
(***************************************************************************)
EXTENDS ModuleLifecycleState

(* ---------------------------- launch -------------------------------- *)

(* prepareFromConfig hashes antelope.config.ts, then imports it through  *)
(* ConfigLoader.load, which asks jiti with `fresh`: jiti's module cache   *)
(* is off, so every launch reads the file as it is now.                   *)
LaunchPrepare(L) ==
  /\ ~exited /\ lpc[L] = "prepare"
  /\ cfgHash' = [cfgHash EXCEPT ![L] = declared]          \* launch-sequence.ts:151
  /\ cfgSeen' = [cfgSeen EXCEPT ![L] = declared]          \* launch-sequence.ts:155, config-loader.ts:115
  /\ staleRead' = (staleRead \/ cfgSeen'[L] /= declared)
  /\ lpc' = [lpc EXCEPT ![L] = "addModules"]
  /\ UNCHANGED <<declared, edits, changes, genVars, launch, awaiting, loaded, lateStart,
                 sdVars, watching, watched, cfgEvent, restartReq, restartVars, hrVars, procVars>>

Interrupt(L) ==
  /\ lpc' = [lpc EXCEPT ![L] = "interrupted"]
  /\ UNCHANGED <<editVars, genVars, launch, cfgSeen, awaiting, loaded, lateStart,
                 sdVars, watchVars, restartVars, hrVars, procVars>>

(* runLaunchSteps, then the addModules step. *)
LaunchAddModules(L) ==
  /\ ~exited /\ lpc[L] = "addModules"
  /\ IF Stopping(L)                                       \* launch-steps.ts:60
     THEN Interrupt(L)
     ELSE LET S == cfgSeen[L]
              G(m) == nextGen + Cardinality({x \in S : Index(x) < Index(m)})
          IN /\ nextGen + Cardinality(S) <= MaxGen + 1
             /\ loaded' = [loaded EXCEPT ![L] =           \* launch-sequence.ts:368
                  [m \in Modules |-> IF m \in S THEN G(m) ELSE None]]
             /\ gmod' = [g \in Gens |->
                  IF \E m \in S : G(m) = g THEN CHOOSE m \in S : G(m) = g ELSE gmod[g]]
             /\ nextGen' = nextGen + Cardinality(S)
             /\ lpc' = [lpc EXCEPT ![L] = "construct"]
             /\ UNCHANGED <<editVars, state, startPending, launch, cfgSeen, awaiting,
                            lateStart, sdVars, watchVars, restartVars, hrVars, procVars>>

(* runLaunchSteps, then constructAll calls construct on every loaded module. *)
LaunchConstruct(L) ==
  /\ ~exited /\ lpc[L] = "construct"
  /\ IF Stopping(L)                                       \* launch-steps.ts:60
     THEN Interrupt(L)
     ELSE /\ awaiting' = [awaiting EXCEPT ![L] = HeldGens(L)] \* module-manager-construction.ts:24
          /\ lpc' = [lpc EXCEPT ![L] = "constructing"]
          /\ UNCHANGED <<editVars, genVars, launch, cfgSeen, loaded, lateStart, sdVars,
                         watchVars, restartVars, hrVars, procVars>>

(* Module.construct loads the code, then ModuleLifecycle.construct runs.  *)
(* constructEntry skips every generation once the shutdown closed the    *)
(* manager: the shutdown found it Loaded and could not destroy it.        *)
ConstructApply(L, g) ==
  /\ ~exited /\ lpc[L] = "constructing" /\ g \in awaiting[L]
  /\ awaiting' = [awaiting EXCEPT ![L] = @ \ {g}]
  /\ state' = IF state[g] = "Loaded"                      \* module-lifecycle.ts:54
                 /\ ~Closed(L)                             \* module-manager-construction.ts:330
              THEN [state EXCEPT ![g] = "Constructed"]    \* module-lifecycle.ts:59
              ELSE state
  /\ UNCHANGED <<editVars, gmod, nextGen, startPending, launch, lpc, cfgSeen, loaded,
                 lateStart, sdVars, watchVars, restartVars, hrVars, procVars>>

LaunchConstructed(L) ==
  /\ ~exited /\ lpc[L] = "constructing" /\ awaiting[L] = {}
  /\ lpc' = [lpc EXCEPT ![L] = "start"]
  /\ UNCHANGED <<editVars, genVars, launch, cfgSeen, awaiting, loaded, lateStart,
                 sdVars, watchVars, restartVars, hrVars, procVars>>

(* runLaunchSteps, then startAll queues `start` on every loaded module. *)
LaunchStart(L) ==
  /\ ~exited /\ lpc[L] = "start"
  /\ IF Stopping(L)                                       \* launch-steps.ts:60
     THEN Interrupt(L)
     ELSE /\ startPending' = startPending \cup HeldGens(L) \* module-manager-lifecycle.ts:146
          /\ awaiting' = [awaiting EXCEPT ![L] = HeldGens(L)]
          /\ lateStart' = (lateStart \/ Stopping(L))
          /\ lpc' = [lpc EXCEPT ![L] = "starting"]
          /\ UNCHANGED <<editVars, state, gmod, nextGen, launch, cfgSeen, loaded,
                         sdVars, watchVars, restartVars, hrVars, procVars>>

(* ModuleLifecycle.start: Constructed -> Active. *)
StartApply(g) ==
  /\ ~exited /\ g \in startPending
  /\ startPending' = startPending \ {g}
  /\ state' = IF state[g] = "Constructed"                 \* module-lifecycle.ts:72
              THEN [state EXCEPT ![g] = "Active"]         \* module-lifecycle.ts:85
              ELSE state
  /\ UNCHANGED <<editVars, gmod, nextGen, launchVars, sdVars, watchVars,
                 restartVars, hrVars, procVars>>

LaunchStarted(L) ==
  /\ ~exited /\ lpc[L] = "starting" /\ awaiting[L] \cap startPending = {}
  /\ awaiting' = [awaiting EXCEPT ![L] = {}]
  /\ lpc' = [lpc EXCEPT ![L] = "watch"]
  /\ UNCHANGED <<editVars, genVars, launch, cfgSeen, loaded, lateStart, sdVars,
                 watchVars, restartVars, hrVars, procVars>>

(* startProject's post-launch step setupWatching: registers the watcher's *)
(* shutdown handler and the tolerance, then scans every loaded module.    *)
(* The scan opens each folder's watcher before it reads the folder. No    *)
(* listener is set yet, so an edit it notices starts no reload here.      *)
LaunchWatch(L) ==
  /\ ~exited /\ lpc[L] = "watch"
  /\ IF Stopping(L)                                       \* launch-steps.ts:60
     THEN Interrupt(L)
     ELSE /\ watching' = [watching EXCEPT ![L] = "setup"]  \* project-launch.ts:94-97
          /\ tolerance' = tolerance + 1                   \* runtime-bootstrap.ts:73
          /\ watched' = [watched EXCEPT ![L] = Held(L)]   \* project-launch.ts:100-103
          /\ lpc' = [lpc EXCEPT ![L] = "hashConfig"]
          /\ UNCHANGED <<editVars, genVars, launch, cfgSeen, awaiting, loaded, lateStart,
                         sdVars, cfgHash, cfgEvent, restartReq, restartVars, hrVars,
                         staleWork, sigint, exited, crashed, crashedWhileWatching>>

(* FileWatcher.watchFile keeps the hash prepareFromConfig took. *)
LaunchHashConfig(L) ==
  /\ ~exited /\ lpc[L] = "hashConfig"
  /\ lpc' = [lpc EXCEPT ![L] = "startWatching"]          \* project-launch.ts:108-127, file-watcher.ts:91-94
  /\ UNCHANGED <<editVars, genVars, launch, cfgSeen, awaiting, loaded, lateStart,
                 sdVars, watching, watched, cfgHash, cfgEvent, restartReq, restartVars, hrVars,
                 procVars>>

(* FileWatcher.startWatching, which checks antelope.config.ts against    *)
(* its hash once.                                                         *)
LaunchWatching(L) ==
  /\ ~exited /\ lpc[L] = "startWatching"
  /\ watching' = [watching EXCEPT ![L] =
       IF watching[L] = "stopped" THEN "stopped" ELSE "yes"] \* file-watcher.ts:113, project-launch.ts:130
  /\ cfgEvent' = [cfgEvent EXCEPT ![L] =
       cfgEvent[L] \/ watching[L] /= "stopped"]          \* file-watcher.ts:135, :142-147
  /\ lpc' = [lpc EXCEPT ![L] = "postLaunch"]
  /\ UNCHANGED <<editVars, genVars, launch, cfgSeen, awaiting, loaded, lateStart,
                 sdVars, watched, cfgHash, restartReq, restartVars, hrVars, procVars>>

(* runLaunchSteps checks once more before the REPL step; startProject     *)
(* returns, and restartProject withdraws its tolerance and clears         *)
(* isRestarting.                                                          *)
LaunchReturns(L) ==
  /\ ~exited /\ lpc[L] = "postLaunch"
  /\ IF Stopping(L)                                       \* launch-steps.ts:60
     THEN Interrupt(L)
     ELSE /\ lpc' = [lpc EXCEPT ![L] = "running"]
          /\ IF restartPc = "start" /\ L = launch
             THEN /\ tolerance' = tolerance - 1           \* project-launch.ts:242
                  /\ isRestarting' = FALSE                \* project-launch.ts:243
                  /\ restartPc' = "idle"
             ELSE UNCHANGED <<isRestarting, restartPc, tolerance>>
          /\ UNCHANGED <<editVars, genVars, launch, cfgSeen, awaiting, loaded, lateStart,
                         sdVars, watchVars, restartFrom, hrVars, staleWork, sigint,
                         exited, crashed, crashedWhileWatching>>

(* ----------------------- config edits and restarts ---------------------- *)

(* `ajs project modules add/remove` (writeConfig) or the user edits       *)
(* antelope.config.ts; fs.watch reports it to every watcher that runs.    *)
ConfigEdit(m) ==
  /\ ~exited /\ edits < MaxEdits
  /\ declared' = IF m \in declared THEN declared \ {m} ELSE declared \cup {m}
  /\ edits' = edits + 1
  /\ UNCHANGED staleRead
  /\ cfgEvent' = [L \in Launches |-> cfgEvent[L] \/ watching[L] = "yes"]
  /\ UNCHANGED <<changes, genVars, launchVars, sdVars, watching, watched, cfgHash,
                 restartReq, restartVars, hrVars, procVars>>

(* FileWatcher.handleWatchedFileChange: hash, compare, call the listener. *)
(* Its fs reads resolve in a later poll phase than the setImmediate       *)
(* LaunchReturns awaits, so it never runs while L is in postLaunch.       *)
ConfigNoticed(L) ==
  /\ ~exited /\ cfgEvent[L] /\ lpc[L] /= "postLaunch"
  /\ cfgEvent' = [cfgEvent EXCEPT ![L] = FALSE]
  /\ IF watching[L] = "yes"                               \* file-watcher.ts:201, :260
        /\ declared /= cfgHash[L]                         \* file-watcher.ts:255
     THEN /\ cfgHash' = [cfgHash EXCEPT ![L] = declared]  \* file-watcher.ts:259
          /\ restartReq' = [restartReq EXCEPT ![L] = TRUE] \* file-watcher.ts:263-264
     ELSE UNCHANGED <<cfgHash, restartReq>>
  /\ UNCHANGED <<editVars, genVars, launchVars, sdVars, watching, watched,
                 restartVars, hrVars, procVars>>

(* restartUnlessOwnWrite found a change not the runtime's own, and        *)
(* restartProject runs: unless a restart runs or the active launch is     *)
(* already stopping, it holds a tolerance for the whole restart, then     *)
(* shuts the active launch down.                                          *)
RestartRequested(L) ==
  /\ ~exited /\ restartReq[L]
  /\ restartReq' = [restartReq EXCEPT ![L] = FALSE]
  /\ IF \/ isRestarting                                   \* project-launch.ts:228
        \/ armed /= None /\ Stopping(armed)               \* project-launch.ts:229-230
     THEN UNCHANGED <<isRestarting, restartPc, restartFrom, sd, sdLeft, tolerance>>
     ELSE /\ isRestarting' = TRUE                         \* project-launch.ts:231
          /\ tolerance' = tolerance + 1                   \* project-launch.ts:232
          /\ restartPc' = "shutdown"
          /\ restartFrom' = armed
          /\ IF armed /= None THEN BeginShutdown(armed)   \* project-launch.ts:235
             ELSE UNCHANGED <<sd, sdLeft>>
  /\ UNCHANGED <<editVars, genVars, launchVars, exitReq, armed, watching, watched,
                 cfgHash, cfgEvent, hrVars, staleWork, sigint, exited, crashed,
                 crashedWhileWatching>>

(* The shutdown resolved: startProject runs the next launch, and          *)
(* runLaunchSequence arms its ShutdownManager before its first await.     *)
RestartLaunches ==
  /\ ~exited /\ restartPc = "shutdown"
  /\ IF restartFrom = None THEN TRUE ELSE sd[restartFrom] = "done"
  /\ launch < MaxLaunch
  /\ launch' = launch + 1                                 \* project-launch.ts:236
  /\ lpc' = [lpc EXCEPT ![launch + 1] = "prepare"]
  /\ armed' = launch + 1                                  \* launch-sequence.ts:297, process-claim.ts:160
  /\ restartPc' = "start"
  /\ UNCHANGED <<editVars, genVars, cfgSeen, awaiting, loaded, lateStart, sd, sdLeft,
                 exitReq, watchVars, isRestarting, restartFrom, hrVars, procVars>>

(* A shutdown interrupted the restart's launch: once it resolves, the     *)
(* launch rejects with LaunchInterruptedError, and restartProject ends    *)
(* there, withdraws its tolerance and clears isRestarting.                *)
RestartInterrupted ==
  /\ ~exited /\ restartPc = "start"
  /\ lpc[launch] = "interrupted" /\ sd[launch] = "done"  \* launch-sequence.ts:305, project-launch.ts:208
  /\ tolerance' = tolerance - 1                           \* project-launch.ts:238, :242
  /\ isRestarting' = FALSE                                \* project-launch.ts:243
  /\ restartPc' = "idle"
  /\ UNCHANGED <<editVars, genVars, launchVars, sdVars, watchVars, restartFrom, hrVars,
                 staleWork, sigint, exited, crashed, crashedWhileWatching>>

(* ------------------------------ shutdown -------------------------------- *)

(* Ctrl+C. With no ShutdownManager listening, Node's default kills the    *)
(* process.                                                               *)
Sigint ==
  /\ ~exited /\ ~sigint
  /\ sigint' = TRUE
  /\ IF armed /= None                                     \* process-claim.ts:42, :52
     THEN /\ exitReq' = [exitReq EXCEPT ![armed] = TRUE]  \* shutdown-manager.ts:190
          /\ BeginShutdown(armed)
          /\ UNCHANGED exited
     ELSE /\ exited' = TRUE
          /\ UNCHANGED <<exitReq, sd, sdLeft>>
  /\ UNCHANGED <<editVars, genVars, launchVars, armed, watchVars, restartVars, hrVars,
                 tolerance, staleWork, crashed, crashedWhileWatching>>

(* stopAll stops one module: entry.module as the loop reaches it.         *)
SdStop(L, m) ==
  /\ ~exited /\ sd[L] = "stopAll" /\ m \in sdLeft[L]
  /\ loaded[L][m] \notin startPending                     \* module-lifecycle.ts:164
  /\ sdLeft' = [sdLeft EXCEPT ![L] = @ \ {m}]
  /\ state' = IF loaded[L][m] /= None /\ state[loaded[L][m]] = "Active" \* module-lifecycle.ts:93
              THEN [state EXCEPT ![loaded[L][m]] = "Constructed"]     \* module-lifecycle.ts:108
              ELSE state
  /\ UNCHANGED <<editVars, gmod, nextGen, startPending, launchVars, sd, exitReq, armed,
                 watchVars, restartVars, hrVars, procVars>>

SdStopDone(L) ==
  /\ ~exited /\ sd[L] = "stopAll" /\ sdLeft[L] = {}
  /\ sd' = [sd EXCEPT ![L] = "destroyAll"]
  /\ sdLeft' = [sdLeft EXCEPT ![L] = Held(L)]             \* module-manager-lifecycle.ts:206
  /\ UNCHANGED <<editVars, genVars, launchVars, exitReq, armed, watchVars, restartVars,
                 hrVars, procVars>>

(* destroyAll destroys one module: entry.module as the loop reaches it.   *)
SdDestroy(L, m) ==
  /\ ~exited /\ sd[L] = "destroyAll" /\ m \in sdLeft[L]
  /\ loaded[L][m] \notin startPending                     \* module-lifecycle.ts:164
  /\ sdLeft' = [sdLeft EXCEPT ![L] = @ \ {m}]
  /\ IF loaded[L][m] /= None /\ state[loaded[L][m]] /= "Loaded" \* module.ts:240
     THEN /\ state' = [state EXCEPT ![loaded[L][m]] = "Loaded"] \* module-lifecycle.ts:146
          /\ staleWork' = TRUE
     ELSE UNCHANGED <<state, staleWork>>
  /\ UNCHANGED <<editVars, gmod, nextGen, startPending, launchVars, sd, exitReq, armed,
                 watchVars, restartVars, hrVars, tolerance, sigint, exited, crashed,
                 crashedWhileWatching>>

(* clearManagedState empties ModuleManager.loaded. *)
SdClear(L) ==
  /\ ~exited /\ sd[L] = "destroyAll" /\ sdLeft[L] = {}
  /\ loaded' = [loaded EXCEPT ![L] = [m \in Modules |-> None]] \* module-manager-lifecycle.ts:221, :249
  /\ sd' = [sd EXCEPT ![L] = "watcher"]
  /\ UNCHANGED <<editVars, genVars, launch, lpc, cfgSeen, awaiting, lateStart, sdLeft,
                 exitReq, armed, watchVars, restartVars, hrVars, procVars>>

(* Priority 20: hotReload.clear() and watcher.stopWatching(). *)
SdWatcher(L) ==
  /\ ~exited /\ sd[L] = "watcher"
  /\ IF watching[L] /= "none"
     THEN /\ watching' = [watching EXCEPT ![L] = "stopped"] \* project-launch.ts:95-96
          /\ pending' = [pending EXCEPT ![L] = {}]        \* hot-reload.ts:34
          /\ rePending' = [rePending EXCEPT ![L] = {}]    \* hot-reload.ts:35
     ELSE UNCHANGED <<watching, pending, rePending>>
  /\ sd' = [sd EXCEPT ![L] = "release"]
  /\ UNCHANGED <<editVars, genVars, launchVars, sdLeft, exitReq, armed, watched, cfgHash,
                 cfgEvent, restartReq, restartVars, flushing, batch, rl, procVars>>

(* Priority 10, registered first by claimProcess: release the managers. *)
SdRelease(L) ==
  /\ ~exited /\ sd[L] = "release"
  /\ armed' = IF armed = L THEN None ELSE armed           \* process-claim.ts:156
  /\ sd' = [sd EXCEPT ![L] = "tolerance"]
  /\ UNCHANGED <<editVars, genVars, launchVars, sdLeft, exitReq, watchVars, restartVars,
                 hrVars, procVars>>

(* Priority 10, registered by setupWatching: withdraw the tolerance. *)
SdTolerance(L) ==
  /\ ~exited /\ sd[L] = "tolerance"
  /\ tolerance' = IF watching[L] /= "none" THEN tolerance - 1 ELSE tolerance \* project-launch.ts:57
  /\ sd' = [sd EXCEPT ![L] = "exiting"]
  /\ UNCHANGED <<editVars, genVars, launchVars, sdLeft, exitReq, armed, watchVars,
                 restartVars, hrVars, staleWork, sigint, exited, crashed,
                 crashedWhileWatching>>

(* executeShutdown: process.exit when an exit code was requested. *)
SdExit(L) ==
  /\ ~exited /\ sd[L] = "exiting"
  /\ sd' = [sd EXCEPT ![L] = "done"]
  /\ exited' = exitReq[L]                                 \* shutdown-manager.ts:231-232
  /\ UNCHANGED <<editVars, genVars, launchVars, sdLeft, exitReq, armed, watchVars,
                 restartVars, hrVars, tolerance, staleWork, sigint, crashed,
                 crashedWhileWatching>>

(* Work a destroyed generation left behind resumes and fails with         *)
(* ModuleContextInvalidatedError, unhandled.                              *)
StaleWorkFails ==
  /\ ~exited /\ staleWork
  /\ staleWork' = FALSE
  /\ IF tolerance > 0                                     \* runtime-bootstrap.ts:49
     THEN UNCHANGED <<crashed, crashedWhileWatching, exitReq, sd, sdLeft, exited>>
     ELSE /\ crashed' = (crashed \/ ~sigint)
          /\ crashedWhileWatching' = (crashedWhileWatching \/
               (~sigint /\ \E L \in Launches : watching[L] = "yes"))
          /\ IF armed /= None                             \* runtime-bootstrap.ts:25
             THEN /\ exitReq' = [exitReq EXCEPT ![armed] = TRUE] \* runtime-bootstrap.ts:116, :26
                  /\ BeginShutdown(armed)
                  /\ UNCHANGED exited
             ELSE /\ exited' = TRUE                       \* runtime-bootstrap.ts:30
                  /\ UNCHANGED <<exitReq, sd, sdLeft>>
  /\ UNCHANGED <<editVars, genVars, launchVars, armed, watchVars, restartVars, hrVars,
                 tolerance, sigint>>

=============================================================================
