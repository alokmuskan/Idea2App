"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import AccountMenu from "../../components/AccountMenu.jsx";
import BackendPanel from "../../components/BackendPanel.jsx";
import BrandLogo from "../../components/BrandLogo.jsx";
import BlueprintCard from "../../components/BlueprintCard.jsx";
import Chat from "../../components/Chat.jsx";
import DesignCheck from "../../components/DesignCheck.jsx";
import DeployBar from "../../components/DeployBar.jsx";
import ErrorToast from "../../components/ErrorToast.jsx";
import FileLog from "../../components/FileLog.jsx";
import FilesChanged from "../../components/FilesChanged.jsx";
import Preview from "../../components/Preview.jsx";
import ProgressBar from "../../components/ProgressBar.jsx";
import ProviderPicker from "../../components/ProviderPicker.jsx";
import ShellLog from "../../components/ShellLog.jsx";
import TabNotice from "../../components/TabNotice.jsx";
import UsageMeter from "../../components/UsageMeter.jsx";
import VersionHistory from "../../components/VersionHistory.jsx";
import { claimTab, isActiveTab, onTabLost } from "../../lib/activeTab.js";
import { BUILDER_EVENTS, emitBuilderEvent } from "../../lib/builderEvents.js";
import { getBuilderRuntime } from "../../lib/builderRuntime.js";
import { findElementFile } from "../../lib/previewBridge.js";
import { getProjectId, saveCurrentProject } from "../../lib/currentProject.js";
import { loadBackend, sanitizeBackend, saveBackend } from "../../lib/projectBackend.js";
import { loadProviderChoice } from "../../lib/providerChoice.js";

function readStored(key, fallback) {
  if (typeof window === "undefined") return fallback;
  try {
    return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback));
  } catch {
    return fallback;
  }
}

function buildPlan(tasks = []) {
  if (!tasks.length) return "";
  return `<plan>\n${tasks.map((task, index) => `  ${index + 1}. ${task}`).join("\n")}\n</plan>`;
}

function briefToPrompt(brief) {
  return [
    "Build a web app from this product brief.",
    `Problem: ${brief.problem}`,
    `Audience: ${brief.audience}`,
    `Core action: ${brief.coreAction}`,
    `Inspiration: ${brief.inspiration}`,
  ].join("\n");
}

function newDataNote(names) {
  if (!names?.length) return "";
  return (
    `\n\nThis change stores new data: ${names.join(", ")}. Copy the setup SQL from the Database panel and run it ` +
    "in Supabase again. Your existing data stays as it is."
  );
}

function changeBackend(backend, change) {
  return sanitizeBackend({ appId: crypto.randomUUID(), ...backend, ...change });
}

export default function BuilderPage() {
  // "active" once this tab may use the project; see TabNotice for the others.
  const [tabStatus, setTabStatus] = useState("checking");
  const [messages, setMessages] = useState([]);
  const [plan, setPlan] = useState("");
  // { name, symbol, from, to } of the generated app, or null.
  const [brand, setBrand] = useState(null);
  // The generated app's own database, or null; see lib/projectBackend.js.
  const [backend, setBackend] = useState(null);
  // The choice for the plan that is being drafted, or null when none is.
  const [plannedDatabase, setPlannedDatabase] = useState(null);
  const [files, setFiles] = useState([]);
  const [progressLabel, setProgressLabel] = useState("Idle");
  const [progress, setProgress] = useState(0);
  const [routes, setRoutes] = useState([]);
  const [previewUrl, setPreviewUrl] = useState("");
  const [filesChanged, setFilesChanged] = useState(0);
  const [toastVisible, setToastVisible] = useState(false);
  const [toastMessage, setToastMessage] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [deployState, setDeployState] = useState({ vercelUrl: null, githubUrl: null, isLoading: false });
  const [shellLines, setShellLines] = useState([]);

  const [brief, setBrief] = useState(null);
  const [previewReload, setPreviewReload] = useState({ version: 0, route: null });
  const [hydrated, setHydrated] = useState(false);
  // True once this project has generated files; before that, a brief needs an approved plan.
  const [hasBuilt, setHasBuilt] = useState(false);
  // "" until the first save, and always when Supabase is not set up.
  const [saveLabel, setSaveLabel] = useState("");
  // Result of the layout check after a build, or "".
  const [layoutLabel, setLayoutLabel] = useState("");
  // Saved versions of the project, oldest first.
  const [versions, setVersions] = useState([]);
  // Picking an element in the preview, and the element the next message is about.
  const [selecting, setSelecting] = useState(false);
  const [target, setTarget] = useState(null);
  const isLoadingRef = useRef(false);
  const toastTimerRef = useRef(null);

  useEffect(() => {
    let alive = true;
    const stopListening = onTabLost(() => setTabStatus((status) => (status === "active" ? "lost" : status)));
    claimTab().then((active) => alive && setTabStatus(active ? "active" : "elsewhere"));
    return () => {
      alive = false;
      stopListening();
    };
  }, []);

  useEffect(() => {
    if (tabStatus !== "active") return;
    setMessages(readStored("builder:messages", []));
    const storedState = readStored("builder:projectState", {});
    if (Array.isArray(storedState.routes)) {
      setRoutes(storedState.routes);
    }
    setBrief(readStored("builder:brief", null));
    setPlan(readStored("builder:plan", ""));
    setBrand(readStored("builder:brand", null));
    setBackend(loadBackend());
    setHasBuilt(readStored("builder:files", []).length > 0);
    setHydrated(true);
  }, [tabStatus]);

  useEffect(() => {
    // Wait for the saved history to load, or this would overwrite it with [].
    if (!hydrated || !isActiveTab()) return;
    localStorage.setItem("builder:messages", JSON.stringify(messages));
  }, [messages, hydrated]);

  useEffect(() => {
    if (!hydrated || !isActiveTab()) return;
    localStorage.setItem("builder:plan", JSON.stringify(plan));
  }, [plan, hydrated]);

  useEffect(() => {
    if (!hydrated || !isActiveTab()) return;
    localStorage.setItem("builder:brand", JSON.stringify(brand));
  }, [brand, hydrated]);

  useEffect(() => {
    if (!hydrated || !isActiveTab()) return;
    saveBackend(backend);
  }, [backend, hydrated]);

  // Copy the project to the database once things settle after a change.
  useEffect(() => {
    if (!hydrated || isLoading) return;
    const timer = setTimeout(async () => {
      if (!isActiveTab()) return;
      try {
        const status = await saveCurrentProject();
        setSaveLabel(status === "saved" || status === "copied" ? "Saved" : "");
        if (status === "copied") {
          showToast("This project was changed somewhere else, so your version was saved as a separate copy.");
        }
      } catch (error) {
        setSaveLabel("Not saved");
        showToast(`Could not save the project: ${error instanceof Error ? error.message : "unknown error"}`);
      }
    }, 1500);
    return () => clearTimeout(timer);
  }, [messages, plan, brand, backend, files, hydrated, isLoading]);

  // Arriving from the landing page with a new brief: draft the plan right away.
  useEffect(() => {
    if (hydrated && brief && !hasBuilt && !plan) requestPlan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);

  useEffect(() => {
    if (tabStatus !== "active") return;
    let alive = true;
    (async () => {
      try {
        const runtime = await getBuilderRuntime();
        const restoring = readStored("builder:files", []).length > 0;
        if (restoring) {
          setProgressLabel("Restoring your project");
          setProgress(50);
        }
        await runtime.init();
        if (!alive) return;
        const snapshot = runtime.getSnapshot();
        if (snapshot.files.length) setFiles(snapshot.files.map((file) => ({ ...file, status: "done" })));
        setVersions(snapshot.versions);
        if (snapshot.previewUrl) setPreviewUrl(snapshot.previewUrl);
        if (restoring && !isLoadingRef.current) {
          setProgressLabel("Ready");
          setProgress(100);
        }
      } catch (error) {
        if (!alive) return;
        showToast(`Could not start the runtime: ${error instanceof Error ? error.message : "unknown error"}`);
      }
    })();
    return () => {
      alive = false;
    };
  }, [tabStatus]);

  useEffect(() => {
    const handleFile = (event) => {
      const detail = event.detail || {};
      if (!detail.path) return;
      setFiles((prev) => {
        const existing = prev.find((f) => f.path === detail.path);
        if (existing) {
          return prev.map((f) =>
            f.path === detail.path ? { ...f, status: "done", content: detail.content ?? f.content } : f
          );
        }
        return [...prev, { path: detail.path, content: detail.content || "", status: "done" }];
      });
    };

    const handleShell = (event) => {
      const line = String(event.detail?.line || "");
      if (!line) return;
      const lines = line.split(/\r?\n/).filter(Boolean);
      setShellLines((prev) => {
        const next = [...prev, ...lines];
        return next.length > 200 ? next.slice(-200) : next;
      });
      // Hot-reload output after a build must not move the progress bar back.
      if (!isLoadingRef.current) return;
      if (line.toLowerCase().includes("install")) {
        setProgressLabel("Installing dependencies");
        setProgress(55);
      } else if (line.toLowerCase().includes("vite")) {
        setProgressLabel("Starting dev server");
        setProgress(85);
      }
    };

    const handleError = (event) => {
      if (event?.detail?.fixed) {
        showToast("Issue detected and fixed automatically.");
      } else {
        showToast(`Issue detected: ${event?.detail?.error || "unknown error"}`);
      }
    };

    const handleProjectState = (event) => {
      const state = event.detail || {};
      if (Array.isArray(state.routes)) setRoutes(state.routes);
      if (isActiveTab()) localStorage.setItem("builder:projectState", JSON.stringify(state));
    };

    const handlePreview = (event) => {
      if (!event.detail?.url) return;
      setPreviewUrl(event.detail.url);
      // The URL is the same after a restart, so force the iframe to reload.
      setPreviewReload((prev) => ({ version: prev.version + 1, route: null }));
    };

    const handleReload = (event) => {
      setPreviewReload((prev) => ({ version: prev.version + 1, route: event.detail?.route || null }));
    };

    const handleHealing = (event) => {
      const { state, message } = event.detail || {};
      if (state === "fixing") {
        showToast(`Issue detected, fixing it automatically: ${String(message).slice(0, 200)}`, { sticky: true });
        setProgressLabel("Fixing an issue");
        setProgress(70);
        return;
      }
      if (state === "cancelled") {
        setToastVisible(false);
        return;
      }
      showToast(
        state === "fixed"
          ? "Issue detected and fixed automatically."
          : `${String(message).slice(0, 300)} Describe the problem in chat to try again.`
      );
      setProgressLabel(state === "fixed" ? "Ready" : "Needs attention");
      setProgress(100);
    };

    const handleLayout = (event) => {
      const { state, count } = event.detail || {};
      const problems = `${count} layout ${count === 1 ? "problem" : "problems"}`;
      if (state === "checking") setLayoutLabel("Checking layout");
      if (state === "fixing") {
        setLayoutLabel("Fixing layout");
        showToast(`Found ${problems}, fixing automatically.`);
      }
      if (state === "clean" || state === "cancelled") setLayoutLabel("");
      if (state === "fixed") {
        setLayoutLabel("Layout OK");
        showToast("Layout problems fixed automatically.");
      }
      if (state === "found") setLayoutLabel(problems);
    };

    const handleVersions = (event) => {
      setVersions(event.detail.versions);
      if (event.detail.error) showToast(`Could not save a version: ${event.detail.error.message || "unknown error"}`);
    };

    const handleDataModel = (event) => setBackend((prev) => changeBackend(prev, { model: event.detail }));

    const handleFilesChanged = (event) => {
      const count = Number(event.detail?.count || 0);
      setFilesChanged(count);
    };

    window.addEventListener(BUILDER_EVENTS.FILE_WRITTEN, handleFile);
    window.addEventListener(BUILDER_EVENTS.SHELL_OUTPUT, handleShell);
    window.addEventListener(BUILDER_EVENTS.ERROR, handleError);
    window.addEventListener(BUILDER_EVENTS.PROJECT_STATE, handleProjectState);
    window.addEventListener(BUILDER_EVENTS.PREVIEW_URL, handlePreview);
    window.addEventListener(BUILDER_EVENTS.PREVIEW_RELOAD, handleReload);
    window.addEventListener(BUILDER_EVENTS.HEALING, handleHealing);
    window.addEventListener(BUILDER_EVENTS.LAYOUT, handleLayout);
    window.addEventListener(BUILDER_EVENTS.VERSIONS, handleVersions);
    window.addEventListener(BUILDER_EVENTS.DATA_MODEL, handleDataModel);
    window.addEventListener(BUILDER_EVENTS.FILES_CHANGED, handleFilesChanged);

    return () => {
      window.removeEventListener(BUILDER_EVENTS.FILE_WRITTEN, handleFile);
      window.removeEventListener(BUILDER_EVENTS.SHELL_OUTPUT, handleShell);
      window.removeEventListener(BUILDER_EVENTS.ERROR, handleError);
      window.removeEventListener(BUILDER_EVENTS.PROJECT_STATE, handleProjectState);
      window.removeEventListener(BUILDER_EVENTS.PREVIEW_URL, handlePreview);
      window.removeEventListener(BUILDER_EVENTS.PREVIEW_RELOAD, handleReload);
      window.removeEventListener(BUILDER_EVENTS.HEALING, handleHealing);
      window.removeEventListener(BUILDER_EVENTS.LAYOUT, handleLayout);
      window.removeEventListener(BUILDER_EVENTS.VERSIONS, handleVersions);
      window.removeEventListener(BUILDER_EVENTS.DATA_MODEL, handleDataModel);
      window.removeEventListener(BUILDER_EVENTS.FILES_CHANGED, handleFilesChanged);
    };
  }, []);

  function showToast(message, { sticky = false } = {}) {
    clearTimeout(toastTimerRef.current);
    setToastMessage(message);
    setToastVisible(true);
    if (!sticky) toastTimerRef.current = setTimeout(() => setToastVisible(false), 6000);
  }

  // Draft a plan from the brief plus anything the user has added in chat.
  async function requestPlan({ history = messages, previousPlan = "", withDatabase = Boolean(backend?.model) } = {}) {
    if (isLoadingRef.current) return;
    setPlannedDatabase(withDatabase);
    isLoadingRef.current = true;
    setIsLoading(true);
    setProgressLabel("Planning");
    setProgress(20);

    const notes = history.filter((m) => m.role === "user").map((m) => m.content);
    const content = [briefToPrompt(brief), ...notes].join("\n\n");

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          planOnly: true,
          provider: loadProviderChoice(),
          previousPlan,
          withDatabase,
          // Feedback on a plan keeps the name; "Regenerate" asks for a fresh one.
          brandName: previousPlan ? "" : brand?.name,
          messages: [{ role: "user", content }],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Planning failed: ${res.status}`);
      setPlan(data.plan);
      if (data.brand) setBrand(data.brand);
      setBackend((prev) => changeBackend(prev, { model: data.dataModel }));
      setProgressLabel("Waiting for your approval");
    } catch (error) {
      showToast(`Planning failed: ${error instanceof Error ? error.message : "request failed"}`);
      setProgressLabel("Planning failed");
      setProgress(0);
    } finally {
      isLoadingRef.current = false;
      setIsLoading(false);
      setPlannedDatabase(null);
    }
  }

  const handleSelect = useCallback(async (element) => {
    setSelecting(false);
    const runtime = await getBuilderRuntime();
    const file = findElementFile(element, runtime.engine.getFiles());
    if (file) setTarget({ ...element, file });
    else showToast("Could not tell which file this element comes from. Describe the change in chat instead.");
  }, []);

  const handleBlank = useCallback((route) => emitBuilderEvent(BUILDER_EVENTS.PREVIEW_BLANK, { route }), []);

  function handleChatSend(text) {
    if (!needsApproval) return handleSend(text);
    // Nothing is built yet, so treat the message as feedback on the plan.
    const history = [...messages, { role: "user", content: text }];
    setMessages(history);
    return requestPlan({ history });
  }

  async function handleSend(text, approvedPlan = "", element = target) {
    if (isLoadingRef.current) return;
    isLoadingRef.current = true;
    setIsLoading(true);
    setSelecting(false);
    const skipsPlan = Boolean(approvedPlan || element);
    setProgressLabel(skipsPlan ? "Generating files" : "Planning");
    setProgress(skipsPlan ? 35 : 20);

    const content = element ? `${text}\n\n(Selected: <${element.tag}> in ${element.file})` : text;
    const nextMessages = [...messages, { role: "user", content }];
    setMessages(nextMessages);

    let runtime = null;
    try {
      runtime = await getBuilderRuntime();
      await runtime.init();
      const result = await runtime.runTurn(
        {
          messages: brief
            ? [{ role: "user", content: briefToPrompt(brief) }, ...nextMessages]
            : nextMessages,
          brand,
          target: element,
          request: text,
          ...(approvedPlan ? { intent: "create", plan: approvedPlan } : {}),
          stream: true,
        },
        {
          onPlan: (tasks) => {
            // Keep showing the plan the user approved, not the generator's restatement.
            if (!approvedPlan) setPlan(buildPlan(tasks));
            setProgressLabel("Generating files");
            setProgress(35);
          },
          onFile: (event) => {
            setFiles((prev) => {
              if (prev.some((f) => f.path === event.path)) return prev;
              return [...prev, { path: event.path, content: event.content || "", status: "pending" }];
            });
            setProgressLabel("Writing files");
            setProgress(60);
          },
          onContinue: () => {
            showToast("The answer was too long for one reply, so the AI is continuing it. This can take a minute.");
            setProgressLabel("Continuing");
          },
          onShell: (event) => {
            setProgressLabel(`Running ${event.command}`);
            setProgress(80);
          },
        }
      );

      setFilesChanged(result.filesWritten || 0);
      if (result.filesWritten) setHasBuilt(true);
      setTarget(null);
      const reply =
        result.intent === "explain"
          ? result.explanation || "No explanation was returned."
          : `Build complete. ${result.filesWritten} files written.${newDataNote(result.newData)}`;
      setMessages((prev) => [...prev, { role: "assistant", content: reply }]);
      setProgressLabel("Complete");
      setProgress(100);
    } catch (error) {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: `Error: ${error instanceof Error ? error.message : "Request failed"}` },
      ]);
      setProgressLabel("Error");
      setProgress(0);
    } finally {
      // Drop files that were announced but never written, for example when a build failed halfway.
      if (runtime) setFiles(runtime.getSnapshot().files.map((file) => ({ ...file, status: "done" })));
      isLoadingRef.current = false;
      setIsLoading(false);
    }
  }

  async function handleRestore(version) {
    if (isLoadingRef.current) return;
    isLoadingRef.current = true;
    setIsLoading(true);
    setSelecting(false);
    setTarget(null);
    setProgressLabel("Restoring a version");
    setProgress(50);
    let runtime = null;
    try {
      runtime = await getBuilderRuntime();
      const running = await runtime.restoreVersion(version.id);
      // Also tells the AI, which reads this conversation, that later changes are gone.
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: `Went back to the version "${version.label}". Later changes were undone.` },
      ]);
      if (!running) showToast("The version was restored, but the preview did not start.");
      setProgressLabel(running ? "Ready" : "Needs attention");
      setProgress(100);
    } catch (error) {
      showToast(`Could not restore the version: ${error instanceof Error ? error.message : "unknown error"}`);
      setProgressLabel("Error");
      setProgress(0);
    } finally {
      if (runtime) setFiles(runtime.getSnapshot().files.map((file) => ({ ...file, status: "done" })));
      isLoadingRef.current = false;
      setIsLoading(false);
    }
  }

  async function handleConnect(connection) {
    const next = changeBackend(backend, { connection });
    setBackend(next);
    if (!connection || !hasBuilt) return;
    // The app that is already built has to use the new connection too.
    saveBackend(next);
    try {
      await (await getBuilderRuntime()).updateDatabase();
    } catch (error) {
      showToast(`Could not update the app: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }

  const handleCheckDesign = async (route) => (await getBuilderRuntime()).checkDesign(route);

  // A suggestion is about the whole page, not about an element that is still picked.
  function handleDesignFix(text) {
    setTarget(null);
    return handleSend(text, "", null);
  }

  function handleCopy(file) {
    if (!file?.content) return;
    navigator.clipboard?.writeText(file.content);
  }

  async function handleDeploy() {
    if (files.length === 0) return;
    const appName = brand?.name || brief?.problem?.slice(0, 30) || "idea2app-build";
    setDeployState((prev) => ({ ...prev, isLoading: true }));
    try {
      // Ship what the app really consists of, not what the page lists.
      const runtime = await getBuilderRuntime();
      const res = await fetch("/api/push-deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          files: runtime.getSnapshot().files,
          projectId: getProjectId(),
          name: appName,
          repo: appName,
        }),
      });
      const data = await res.json();
      const problems = [data.error, data.vercel?.error, data.github?.error].filter(Boolean);
      if (problems.length) showToast(`Shipping issue: ${problems.join(" | ").slice(0, 300)}`);
      setDeployState({
        vercelUrl: data.vercel?.url || null,
        githubUrl: data.github?.repoUrl || null,
        isLoading: false,
      });
    } catch (error) {
      showToast(`Shipping failed: ${error instanceof Error ? error.message : "request failed"}`);
      setDeployState((prev) => ({ ...prev, isLoading: false }));
    }
  }

  const needsApproval = Boolean(brief) && !hasBuilt;

  const backendPanel = backend?.model ? (
    <BackendPanel backend={backend} onConnect={handleConnect} disabled={isLoading} />
  ) : null;

  if (tabStatus !== "active") return <TabNotice status={tabStatus} />;

  return (
    <main className="min-h-screen px-6 py-8">
      <header className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <BrandLogo brand={brand} size={56} />
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.3em] text-muted">Builder</p>
            <h1 className="font-display text-3xl tracking-tight">{brand?.name || "Live product studio"}</h1>
            <p className="mt-2 text-sm text-muted">
              {brief?.problem ? `Brief: ${brief.problem}` : "Start a project from the landing page."}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          {saveLabel ? <span className="chip text-muted">{saveLabel}</span> : null}
          {layoutLabel ? <span className="chip text-muted">{layoutLabel}</span> : null}
          <UsageMeter
            refreshKey={`${progressLabel} ${layoutLabel}`}
            paused={isLoading || progressLabel === "Fixing an issue" || layoutLabel === "Fixing layout"}
          />
          <ProviderPicker disabled={isLoading} />
          <AccountMenu next="/builder" disabled={isLoading} />
          <FilesChanged count={filesChanged} />
        </div>
      </header>

      <section className="mx-auto mt-6 grid max-w-7xl gap-6 lg:grid-cols-[1.1fr_1fr]">
        <div className="grid min-w-0 content-start gap-6">
          <BlueprintCard
            plan={plan}
            brand={brand}
            onRename={(name) => setBrand((prev) => ({ ...prev, name }))}
            onConfirm={() => handleSend("Plan approved. Build it.", plan)}
            onRegenerate={() => requestPlan({ previousPlan: plan })}
            dataModel={backend?.model}
            isConnected={Boolean(backend?.connection)}
            usesDatabase={plannedDatabase ?? Boolean(backend?.model)}
            onUsesDatabaseChange={(withDatabase) => requestPlan({ withDatabase })}
            needsApproval={needsApproval}
            isLoading={isLoading}
            autoCollapse={files.length > 0}
          />
          <Chat
            messages={messages}
            onSend={handleChatSend}
            isLoading={isLoading}
            target={target}
            onClearTarget={() => setTarget(null)}
          />
          <ProgressBar label={progressLabel} progress={progress} />
          <FileLog files={files} onCopy={handleCopy} />
          <ShellLog lines={shellLines} />
        </div>
        <div className="grid min-w-0 content-start gap-6">
          {/* First while it is needed to go on, and out of the way afterwards. */}
          {needsApproval ? backendPanel : null}
          <Preview
            url={previewUrl}
            routes={routes}
            title={brand?.name || brief?.coreAction || "Generated app"}
            reload={previewReload}
            onLoaded={() => emitBuilderEvent(BUILDER_EVENTS.PREVIEW_LOADED)}
            selecting={selecting}
            canSelect={hasBuilt && !isLoading}
            onSelectingChange={setSelecting}
            onSelect={handleSelect}
            onBlank={handleBlank}
          />
          {hasBuilt ? (
            <DesignCheck
              routes={routes}
              onCheck={handleCheckDesign}
              onFix={handleDesignFix}
              disabled={isLoading || !previewUrl}
            />
          ) : null}
          <DeployBar
            onDeploy={handleDeploy}
            vercelUrl={deployState.vercelUrl}
            githubUrl={deployState.githubUrl}
            isLoading={deployState.isLoading}
            disabled={files.length === 0}
            supabaseUrl={backend?.model ? backend.connection?.url : ""}
          />
          {needsApproval ? null : backendPanel}
          <VersionHistory versions={versions} onRestore={handleRestore} disabled={isLoading} hasDatabase={Boolean(backend?.model)} />
        </div>
      </section>

      <ErrorToast visible={toastVisible} message={toastMessage} />
    </main>
  );
}
