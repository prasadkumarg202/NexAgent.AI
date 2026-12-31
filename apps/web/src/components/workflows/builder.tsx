"use client";
import "@xyflow/react/dist/style.css";
import { before, canFail, checkGraph, defaults, fieldOn, isStart, NODES, portsOf, spec, type Graph, type GraphNode, type NodeType } from "@agentops/server/shared";
import { applyEdgeChanges, applyNodeChanges, Background, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, useReactFlow, type Connection, type Edge, type Node, type NodeProps } from "@xyflow/react";
import { CircleAlert, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { DropdownMenu } from "radix-ui";
import { createContext, use, useCallback, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button, cn, inputClass, Panel, Status } from "../ui";
import { ConfigField, type Choices } from "./field";
import { gist, iconOf, StepIcon, TYPES, valuesFor } from "./looks";
import { TestPanel } from "./test-panel";
import { Webhook } from "./webhook";

type Data = { step: Omit<GraphNode, "x" | "y" | "id"> };
type StepNode = Node<Data, "step">;
const Bad = createContext<Set<string>>(new Set());
const GROUPS = ["AI", "Talk", "CRM", "Flow", "Connect"] as const;
const toNode = (n: GraphNode): StepNode => ({ id: n.id, type: "step", position: { x: n.x, y: n.y }, data: { step: { type: n.type, name: n.name, config: n.config, retries: n.retries } } });
const line = (from: string, port: string, to: string): Edge => ({ id: `${from}.${port}`, source: from, sourceHandle: port, target: to, type: "smoothstep", markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 } });
const toGraph = (nodes: StepNode[], edges: Edge[]): Graph => ({
  nodes: nodes.map(({ id, position, data: { step } }) => ({ id, type: step.type, ...(step.name ? { name: step.name } : {}), x: Math.round(position.x), y: Math.round(position.y), config: step.config, ...(step.retries !== undefined ? { retries: step.retries } : {}) })),
  edges: edges.map((e) => ({ from: e.source, port: e.sourceHandle ?? "next", to: e.target })),
});

function StepCard({ id, data: { step }, selected }: NodeProps<StepNode>) {
  const s = spec(step.type)!, ports = portsOf(step.type), bad = use(Bad).has(id), line = gist(step), several = ports.length > (canFail(step.type) ? 2 : 1);
  return <div className={cn("w-60 rounded-lg border bg-card text-left shadow-sm", selected ? "border-brand ring-2 ring-brand/25" : bad ? "border-warn" : "border-field/50", isStart(step.type) && "rounded-t-3xl")}>
    {!isStart(step.type) && <Handle type="target" position={Position.Top} className="size-3! border-2! border-card! bg-soft!" />}
    <div className="px-3.5 pt-3 pb-2"><p className="flex items-center gap-2 font-semibold"><StepIcon type={step.type} /><span className="min-w-0 flex-1 truncate">{step.name || s.label}</span>{bad && <CircleAlert role="img" aria-label="Not finished" className="size-4 shrink-0 text-warn" />}</p>{line && <p className="mt-0.5 line-clamp-2 text-sm break-words text-soft">{line}</p>}</div>
    <div className="relative flex min-h-6 border-t border-line px-1 text-xs text-soft">{ports.map(([p, label]) => <div key={p} className="relative flex-1 px-1 py-1 text-center">{several || p === "failed" ? label : " "}<Handle id={p} type="source" position={Position.Bottom} className={cn("size-3! border-2! border-card!", p === "failed" || p === "no" || p === "refused" ? "bg-bad!" : "bg-brand!")} /></div>)}</div>
  </div>;
}
const nodeTypes = { step: StepCard };

export interface Loaded { id: string; name: string; status: string; graph: Graph; changed: boolean; trigger_type: string | null }
export const Builder = (p: Props) => <ReactFlowProvider><Canvas {...p} /></ReactFlowProvider>;
interface Props { w: Loaded; choices: Choices; canEdit: boolean; runs: string }
function Canvas({ w, choices, canEdit, runs }: Props) {
  const router = useRouter(), flow = useReactFlow<StepNode, Edge>();
  const [nodes, setNodes] = useState<StepNode[]>(() => w.graph.nodes.map(toNode)), [edges, setEdges] = useState<Edge[]>(() => w.graph.edges.map((e) => line(e.from, e.port, e.to)));
  const [sel, setSel] = useState<string | null>(null), [name, setName] = useState(w.name), [state, setState] = useState<"saved" | "saving" | "error">("saved"), [error, setError] = useState(""), [changed, setChanged] = useState(w.changed), [busy, setBusy] = useState(false), [testing, setTesting] = useState(false);
  const graph = toGraph(nodes, edges), text = JSON.stringify(graph), problems = checkGraph(graph), bad = new Set(problems.flatMap((p) => (p.node ? [p.node] : [])));

  // ---- saving. The drawing is a draft, so it is saved as you go. What runs is the published version.
  const stored = useRef({ text, name: w.name }), latest = useRef({ text, name }), queue = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => { latest.current = { text, name }; }, [text, name]);
  const save = useCallback((): Promise<void> => {
    const go = async () => {
      const now = latest.current, was = stored.current, body: Record<string, unknown> = {};
      if (now.text !== was.text) body.graph = JSON.parse(now.text);
      if (now.name.trim() !== was.name && now.name.trim().length > 1) body.name = now.name.trim();
      if (!Object.keys(body).length) return;
      setState("saving");
      try {
        await api("PATCH", `/workflows/${w.id}`, body);
        stored.current = { text: now.text, name: now.name.trim() }; setState("saved"); setError("");
        // The server has the key now, so the page forgets it.
        const sent = new Map((JSON.parse(now.text) as Graph).nodes.filter((n) => n.type === "http" && n.config.secret && n.config.secret !== "kept").map((n) => [n.id, n.config.secret]));
        if (sent.size) setNodes((l) => l.map((n) => (sent.get(n.id) && n.data.step.config.secret === sent.get(n.id) ? { ...n, data: { step: { ...n.data.step, config: { ...n.data.step.config, secret: "kept" } } } } : n)));
      } catch (e) { setState("error"); setError((e as Error).message); throw e; }
    };
    const p = queue.current.then(go, go); queue.current = p; return p;
  }, [w.id]);
  useEffect(() => {
    if (!canEdit || (text === stored.current.text && name.trim() === stored.current.name)) return;
    if (text !== stored.current.text) setChanged(true);
    const t = setTimeout(() => { save().catch(() => {}); }, 900); return () => clearTimeout(t);
  }, [text, name, save, canEdit]);
  useEffect(() => {
    const dirty = () => latest.current.text !== stored.current.text || (latest.current.name.trim() !== stored.current.name && latest.current.name.trim().length > 1);
    const warn = (e: BeforeUnloadEvent) => { if (canEdit && dirty()) e.preventDefault(); };
    addEventListener("beforeunload", warn); return () => { removeEventListener("beforeunload", warn); if (canEdit && dirty()) save().catch(() => {}); };
  }, [save, canEdit]);
  const act = async (fn: () => Promise<string>) => { setBusy(true); try { await save(); toast.success(await fn()); router.refresh(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); } };

  // ---- drawing
  const edit = (id: string, x: Partial<Data["step"]>) => setNodes((l) => l.map((n) => (n.id === id ? { ...n, data: { step: { ...n.data.step, ...x } } } : n)));
  const connect = (from: string, port: string, to: string | null) => setEdges((l) => [...l.filter((e) => e.id !== `${from}.${port}`), ...(to ? [line(from, port, to)] : [])]);
  const allowed = (c: Connection | Edge) => { const t = nodes.find((n) => n.id === c.target); return !!t && c.source !== c.target && !isStart(t.data.step.type) && !before(graph)(c.source).has(c.target); };
  const remove = (id: string) => { setNodes((l) => l.filter((n) => n.id !== id)); setEdges((l) => l.filter((e) => e.source !== id && e.target !== id)); setSel(null); };
  function pick(id: string | null, look = false) {
    setSel(id); setNodes((l) => l.map((n) => ({ ...n, selected: n.id === id })));
    const n = id && look && nodes.find((x) => x.id === id); if (n) void flow.setCenter(n.position.x + 120, n.position.y + 60, { zoom: Math.max(flow.getZoom(), 0.8), duration: 250 });
  }
  /** Adds a step under the chosen one, and connects it to that step's first free exit. */
  function add(type: NodeType, after?: { id: string; port: string }) {
    const stem = type.replace(/^(crm|send)\./, "").replace(/^start\..*/, "start"); let k = 1; while (nodes.some((n) => n.id === stem + k)) k++;
    const id = stem + k, low = nodes.reduce<StepNode | undefined>((a, n) => (!a || n.position.y > a.position.y ? n : a), undefined), from = nodes.find((n) => n.id === (after?.id ?? sel)) ?? low, ports = from ? portsOf(from.data.step.type).map(([p]) => p) : [];
    const port = after?.port ?? ports.find((p) => p !== "failed" && !edges.some((e) => e.id === `${from!.id}.${p}`)), at = port ? ports.indexOf(port) : 0, many = ports.filter((p) => p !== "failed").length > 1;
    const pos = { x: (from?.position.x ?? 0) + (port === "failed" ? 270 : many ? (at ? 150 : -150) : 0), y: (from?.position.y ?? 0) + (from ? 170 : 0) };
    while (nodes.some((n) => Math.abs(n.position.x - pos.x) < 250 && Math.abs(n.position.y - pos.y) < 120)) pos.x += 270;
    setNodes((l) => [...l.map((n) => ({ ...n, selected: false })), { ...toNode({ id, type, x: pos.x, y: pos.y, config: defaults(type), ...(type === "ai" || type === "search" ? { retries: 2 } : {}) }), selected: true }]);
    if (from && port) setEdges((l) => [...l.filter((e) => e.id !== `${from.id}.${port}`), line(from.id, port, id)]);
    setSel(id); setTimeout(() => void flow.setCenter(pos.x + 120, pos.y + 40, { zoom: Math.max(Math.min(flow.getZoom(), 1), 0.7), duration: 250 }), 60);
  }
  const chosen = nodes.find((n) => n.id === sel), live = w.status !== "draft", start = nodes.find((n) => isStart(n.data.step.type));

  return <>
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <input aria-label="Workflow name" value={name} readOnly={!canEdit} maxLength={120} onChange={(e) => setName(e.target.value)} className="min-w-0 flex-1 basis-64 rounded-md border border-transparent bg-transparent px-2 py-1 text-2xl font-semibold tracking-tight hover:border-line focus:border-field focus:bg-card" />
      <Status value={w.status} />{canEdit && <span role="status" className={cn("text-sm", state === "error" ? "text-bad" : "text-soft")}>{state === "saving" ? "Saving…" : state === "error" ? "Not saved" : live && changed ? "Draft saved. Not live yet." : "Saved"}</span>}
      {canEdit && <div className="flex flex-wrap gap-2">{live && <Button variant="outline" disabled={busy} onClick={() => void act(async () => { await api("PATCH", `/workflows/${w.id}`, { status: w.status === "active" ? "paused" : "active" }); return w.status === "active" ? "Workflow paused" : "Workflow switched on"; })}>{w.status === "active" ? "Pause" : "Switch on"}</Button>}
        <Button variant="outline" disabled={busy || problems.length > 0} onClick={() => setTesting(true)}>Test</Button>
        <Button disabled={busy || problems.length > 0 || (live && !changed)} onClick={() => void act(async () => { const r = await api("POST", `/workflows/${w.id}/publish`); setChanged(false); return `Version ${r.version} is live`; })}>{live ? "Publish changes" : "Publish"}</Button></div>}
    </div>
    {error && <p role="alert" className="mb-4 rounded-md bg-bad-bg px-3 py-2 text-sm text-bad">{error}</p>}
    <div className="grid items-start gap-4 *:min-w-0 lg:grid-cols-[1fr_21rem]">
      <div className="relative h-[34rem] overflow-hidden rounded-lg border border-line bg-card lg:h-[calc(100dvh-11rem)] lg:min-h-[34rem]">
        <Bad value={bad}><ReactFlow<StepNode, Edge> nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ maxZoom: 1, padding: 0.2 }} minZoom={0.25} maxZoom={1.5} nodesDraggable={canEdit} nodesConnectable={canEdit} deleteKeyCode={canEdit ? ["Delete", "Backspace"] : null} multiSelectionKeyCode={null} selectionKeyCode={null}
          onNodesChange={(c) => { setNodes((l) => applyNodeChanges(c, l)); for (const x of c) if (x.type === "select" && x.selected) setSel(x.id); }} onEdgesChange={(c) => setEdges((l) => applyEdgeChanges(c, l))} onNodesDelete={() => setSel(null)} onPaneClick={() => setSel(null)}
          onConnect={(c) => connect(c.source, c.sourceHandle ?? "next", c.target)} isValidConnection={allowed} ariaLabelConfig={{ "node.a11yDescription.default": "Press Enter to choose this step. Its settings and connections are beside the drawing.", "controls.ariaLabel": "View" }}>
          <Background gap={20} color="var(--color-line)" /><Controls showInteractive={false} position="bottom-right" /></ReactFlow></Bad>
        {canEdit && <div className="absolute top-3 left-3 z-10"><AddMenu onAdd={add}><Button><Plus aria-hidden className="size-4" />Add step</Button></AddMenu></div>}
      </div>
      <div className="space-y-4">
        {testing ? <TestPanel id={w.id} start={start?.data.step.type ?? ""} save={save} runs={runs} onClose={() => setTesting(false)} />
          : chosen ? <StepPanel key={chosen.id} node={chosen} nodes={nodes} edges={edges} graph={graph} problems={problems.filter((p) => p.node === chosen.id)} choices={choices} canEdit={canEdit} edit={edit} connect={connect} remove={remove} add={add} allowed={allowed} onClose={() => pick(null)}>{chosen.data.step.type === "start.webhook" && canEdit && <Webhook id={w.id} live={w.status === "active" && w.trigger_type === "webhook"} />}</StepPanel>
          : <Panel title={problems.length ? "Before you can publish" : "Ready"}>{problems.length ? <ul className="divide-y divide-line">{problems.map((p, i) => <li key={i}>{p.node ? <button type="button" onClick={() => pick(p.node, true)} className="w-full px-5 py-3 text-left text-sm hover:bg-paper">{p.message}</button> : <p className="px-5 py-3 text-sm">{p.message}</p>}</li>)}</ul> : <p className="p-5 text-sm text-soft">Nothing is missing. Choose a step to change it{canEdit ? ", test it with example data, or publish it" : ""}.</p>}</Panel>}
        <label className="block text-sm lg:sr-only lg:focus-within:not-sr-only"><span className="mb-1 block font-medium">Go to a step</span><select value={sel ?? ""} onChange={(e) => pick(e.target.value || null, true)} className={inputClass}><option value="">None</option>{nodes.map((n) => <option key={n.id} value={n.id}>{title(n)}</option>)}</select></label>
      </div>
    </div></>;
}
const title = (n: StepNode) => n.data.step.name || spec(n.data.step.type)!.label;
function AddMenu({ onAdd, children }: { onAdd: (t: NodeType) => void; children: React.ReactNode }) {
  return <DropdownMenu.Root><DropdownMenu.Trigger asChild>{children}</DropdownMenu.Trigger><DropdownMenu.Portal><DropdownMenu.Content align="start" sideOffset={6} className="z-50 max-h-[min(30rem,var(--radix-dropdown-menu-content-available-height))] w-72 overflow-y-auto rounded-lg border border-line bg-card p-1 shadow-lg">
    {GROUPS.map((g) => <DropdownMenu.Group key={g}><DropdownMenu.Label className="px-3 pt-2 pb-1 text-sm text-soft">{g}</DropdownMenu.Label>{TYPES.filter((t) => NODES[t].group === g).map((t) => { const Icon = iconOf(t); return <DropdownMenu.Item key={t} onSelect={() => onAdd(t)} className="flex cursor-pointer gap-3 rounded px-3 py-2 outline-none data-highlighted:bg-tint"><Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-soft" /><span className="text-sm"><span className="block font-medium">{NODES[t].label}</span><span className="text-soft">{NODES[t].about}</span></span></DropdownMenu.Item>; })}</DropdownMenu.Group>)}
  </DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root>;
}
function StepPanel({ node, nodes, edges, graph, problems, choices, canEdit, edit, connect, remove, add, allowed, onClose, children }: { node: StepNode; nodes: StepNode[]; edges: Edge[]; graph: Graph; problems: { field?: string; message: string }[]; choices: Choices; canEdit: boolean; edit: (id: string, x: Partial<Data["step"]>) => void; connect: (from: string, port: string, to: string | null) => void; remove: (id: string) => void; add: (t: NodeType, after?: { id: string; port: string }) => void; allowed: (c: Connection) => boolean; onClose: () => void; children?: React.ReactNode }) {
  const { step } = node.data, s = spec(step.type)!, id = useId(), above = before(graph)(node.id), values = valuesFor(node.id, graph.nodes, above), strip = (m: string) => { const t = m.slice(m.indexOf(": ") + 2); return t[0]!.toUpperCase() + t.slice(1); };
  const loose = problems.filter((p) => !p.field);
  return <Panel title={step.name || s.label} action={<Button variant="quiet" onClick={onClose}>Close</Button>}><fieldset disabled={!canEdit} className="space-y-4 p-5">
    <p className="text-sm text-soft">{s.about}</p>
    {loose.map((p, i) => <p key={i} className="rounded-md bg-warn-bg px-3 py-2 text-sm text-warn">{strip(p.message)}</p>)}
    {isStart(step.type) && <div><label htmlFor={id + "t"} className="mb-1 block text-sm font-medium">Starts when</label><select id={id + "t"} value={step.type} onChange={(e) => edit(node.id, { type: e.target.value as NodeType, config: defaults(e.target.value as NodeType) })} className={inputClass}>{TYPES.filter(isStart).map((t) => <option key={t} value={t}>{NODES[t].label}</option>)}</select></div>}
    {s.fields.filter((f) => fieldOn(f, step.config)).map((f) => { const p = problems.find((x) => x.field === f.key); return <ConfigField key={step.type + f.key} f={f} config={step.config} value={step.config[f.key]} values={values} choices={choices} error={p && strip(p.message)} onChange={(v) => edit(node.id, { config: { ...step.config, [f.key]: v } })} />; })}
    {children}
    {s.outside && <div><label htmlFor={id + "r"} className="mb-1 block text-sm font-medium">If it fails, try again</label><select id={id + "r"} value={step.retries ?? 0} onChange={(e) => edit(node.id, { retries: Number(e.target.value) })} className={inputClass}>{["Never", "Once", "Twice", "3 times", "4 times", "5 times"].map((l, i) => <option key={i} value={i}>{l}</option>)}</select>{step.type === "http" && <p className="mt-1 text-sm text-soft">Only if the other system can take the same request twice.</p>}</div>}
    <div className="space-y-3 border-t border-line pt-4">{portsOf(step.type).map(([p, label]) => { const to = edges.find((e) => e.id === `${node.id}.${p}`)?.target ?? "", can = nodes.filter((n) => n.id === to || allowed({ source: node.id, sourceHandle: p, target: n.id, targetHandle: null })); return <div key={p}><label htmlFor={id + p} className="mb-1 block text-sm font-medium">{label}</label><div className="flex gap-1"><select id={id + p} value={to} onChange={(e) => connect(node.id, p, e.target.value || null)} className={inputClass}><option value="">{p === "failed" ? "Stop and mark it as failed" : "Nothing more"}</option>{can.map((n) => <option key={n.id} value={n.id}>{title(n)}</option>)}</select>{canEdit && !to && <AddMenu onAdd={(t) => add(t, { id: node.id, port: p })}><Button variant="outline" aria-label={`Add a step after “${label}”`} className="px-3"><Plus aria-hidden className="size-4" /></Button></AddMenu>}</div></div>; })}</div>
    <div className="border-t border-line pt-4"><label htmlFor={id + "n"} className="mb-1 block text-sm font-medium">Name in the drawing <span className="font-normal text-soft">(optional)</span></label><input id={id + "n"} value={step.name ?? ""} maxLength={80} placeholder={s.label} onChange={(e) => edit(node.id, { name: e.target.value })} className={inputClass} /></div>
    {canEdit && !isStart(step.type) && <Button variant="danger" onClick={() => remove(node.id)}><Trash2 aria-hidden className="size-4" />Remove step</Button>}
  </fieldset></Panel>;
}
