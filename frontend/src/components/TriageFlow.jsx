// TRIAGE FLOW (A7) — a React Flow canvas of the AI triage pipeline.
//
// The pipeline runs in a background job on the server, so from the outside it
// is a black box: you book a token and a priority appears a few seconds later.
// This draws the steps, and lights each one up as the token moves through,
// driven by the same Socket.io events the dashboards already listen to.

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ReactFlow,
  Background,
  Controls,
  MarkerType,
  useNodesState,
  useEdgesState,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import socket from '../services/socket'
import api from '../services/api'

// The six stages, in the order the job runs them.
const STAGES = [
  { id: 'input', label: 'Symptoms', detail: 'Free text from the patient' },
  { id: 'queued', label: 'Job queued', detail: 'Booking returns immediately' },
  { id: 'extract', label: 'Extractor agent', detail: 'Text to structured JSON' },
  { id: 'skills', label: 'Skill loading', detail: 'Matching guideline files' },
  { id: 'assess', label: 'Severity assessor', detail: 'Picks NORMAL / URGENT / EMERGENCY' },
  { id: 'escalate', label: 'Escalation agent', detail: 'Adds the counterfactual' },
  { id: 'done', label: 'Priority set', detail: 'Token updated, dashboards refresh' },
]

const COLORS = {
  idle: { border: '#d1d5db', bg: '#ffffff', text: '#6b7280' },
  active: { border: '#5b4bdb', bg: '#eef0ff', text: '#1a1a2e' },
  done: { border: '#16a34a', bg: '#f0fdf4', text: '#14532d' },
  failed: { border: '#dc2626', bg: '#fef2f2', text: '#7f1d1d' },
}

function nodeStyle(state) {
  const c = COLORS[state] || COLORS.idle
  return {
    border: `2px solid ${c.border}`,
    background: c.bg,
    color: c.text,
    borderRadius: 10,
    padding: '10px 14px',
    width: 190,
    fontSize: 12,
    boxShadow: state === 'active' ? `0 0 0 4px ${c.border}22` : 'none',
    transition: 'all 180ms ease',
  }
}

function buildNodes(stageStates) {
  return STAGES.map((stage, i) => ({
    id: stage.id,
    position: { x: (i % 2 === 0 ? 0 : 240), y: i * 95 },
    data: {
      label: (
        <div style={{ textAlign: 'left' }}>
          <div style={{ fontWeight: 600, marginBottom: 2 }}>{stage.label}</div>
          <div style={{ fontSize: 10, opacity: 0.75 }}>{stage.detail}</div>
        </div>
      ),
    },
    style: nodeStyle(stageStates[stage.id]),
    sourcePosition: 'bottom',
    targetPosition: 'top',
  }))
}

function buildEdges(stageStates) {
  return STAGES.slice(1).map((stage, i) => {
    const from = STAGES[i].id
    const reached = stageStates[stage.id] !== 'idle'
    return {
      id: `${from}-${stage.id}`,
      source: from,
      target: stage.id,
      animated: stageStates[stage.id] === 'active',
      style: { stroke: reached ? '#5b4bdb' : '#d1d5db', strokeWidth: reached ? 2 : 1.5 },
      markerEnd: { type: MarkerType.ArrowClosed, color: reached ? '#5b4bdb' : '#d1d5db' },
    }
  })
}

const allIdle = () => Object.fromEntries(STAGES.map((s) => [s.id, 'idle']))

export default function TriageFlow() {
  const [stageStates, setStageStates] = useState(allIdle)
  const [result, setResult] = useState(null)
  const [symptoms, setSymptoms] = useState('')
  const [doctorId, setDoctorId] = useState('')
  const [doctors, setDoctors] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const [nodes, setNodes, onNodesChange] = useNodesState(buildNodes(allIdle()))
  const [edges, setEdges, onEdgesChange] = useEdgesState(buildEdges(allIdle()))

  useEffect(() => {
    setNodes(buildNodes(stageStates))
    setEdges(buildEdges(stageStates))
  }, [stageStates, setNodes, setEdges])

  useEffect(() => {
    api
      .get('/doctors')
      .then((r) => setDoctors(r.data.doctors || []))
      .catch(() => setDoctors([]))
  }, [])

  // The server only tells us when triage finishes, so the intermediate stages
  // are shown on a short timer. Honest framing: this animates the known
  // pipeline, it does not receive a live event per agent.
  const runVisualStages = useCallback(() => {
    const order = ['input', 'queued', 'extract', 'skills', 'assess', 'escalate']
    order.forEach((id, i) => {
      setTimeout(() => {
        setStageStates((prev) => {
          const next = { ...prev }
          order.slice(0, i).forEach((p) => (next[p] = 'done'))
          next[id] = 'active'
          return next
        })
      }, i * 550)
    })
  }, [])

  useEffect(() => {
    if (!socket.connected) socket.connect()

    const onTriageComplete = (payload) => {
      setStageStates((prev) => {
        const next = { ...prev }
        STAGES.forEach((s) => {
          if (s.id !== 'done') next[s.id] = 'done'
        })
        next.done = payload.needsManualTriage ? 'failed' : 'done'
        return next
      })
      setResult(payload)
      setBusy(false)
    }

    socket.on('queue-update', (payload) => {
      if (payload?.event === 'triage-complete') onTriageComplete(payload)
    })

    return () => socket.off('queue-update')
  }, [])

  const submit = async (e) => {
    e.preventDefault()
    setError(null)
    setResult(null)
    setStageStates(allIdle())
    setBusy(true)
    runVisualStages()

    try {
      await api.post('/tokens/book', { doctorId: Number(doctorId), symptoms })
    } catch (err) {
      setError(err.response?.data?.error?.message || 'Could not book the token')
      setStageStates((prev) => ({ ...prev, done: 'failed' }))
      setBusy(false)
    }
  }

  const resultBanner = useMemo(() => {
    if (!result) return null
    const flagged = result.needsManualTriage
    return (
      <div
        style={{
          marginTop: 12,
          padding: '10px 14px',
          borderRadius: 10,
          border: `1px solid ${flagged ? '#fca5a5' : '#86efac'}`,
          background: flagged ? '#fef2f2' : '#f0fdf4',
          fontSize: 13,
        }}
      >
        <strong>Token #{result.tokenNumber}</strong> &middot; priority{' '}
        <strong>{result.priority}</strong>
        {flagged && (
          <div style={{ marginTop: 4, fontSize: 12 }}>
            The AI could not be reached or returned something unusable, so this token is flagged
            for a clinician to triage by hand.
          </div>
        )}
      </div>
    )
  }, [result])

  return (
    <div style={{ padding: 24, maxWidth: 1100, margin: '0 auto' }}>
      <h1 style={{ fontSize: 22, fontWeight: 700, marginBottom: 4 }}>AI triage flow</h1>
      <p style={{ color: '#6b7280', fontSize: 13, marginBottom: 16 }}>
        Book a token and watch it move through the triage pipeline. Booking returns straight away;
        the priority arrives over Socket.io when the background job finishes.
      </p>

      <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
        <form onSubmit={submit} style={{ flex: '1 1 280px', minWidth: 280 }}>
          <label style={{ fontSize: 12, fontWeight: 600 }}>Doctor</label>
          <select
            value={doctorId}
            onChange={(e) => setDoctorId(e.target.value)}
            required
            style={{ width: '100%', padding: 8, marginBottom: 12, borderRadius: 8, border: '1px solid #d1d5db' }}
          >
            <option value="">Select a doctor</option>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} — {d.department}
              </option>
            ))}
          </select>

          <label style={{ fontSize: 12, fontWeight: 600 }}>Symptoms</label>
          <textarea
            value={symptoms}
            onChange={(e) => setSymptoms(e.target.value)}
            required
            rows={4}
            placeholder="My jaw aches and my arm feels heavy, and I am sweating."
            style={{ width: '100%', padding: 8, marginBottom: 12, borderRadius: 8, border: '1px solid #d1d5db', fontFamily: 'inherit' }}
          />

          <button
            type="submit"
            disabled={busy}
            style={{
              width: '100%',
              padding: '10px 16px',
              borderRadius: 8,
              border: 'none',
              background: busy ? '#a5b4fc' : '#5b4bdb',
              color: 'white',
              fontWeight: 600,
              cursor: busy ? 'default' : 'pointer',
            }}
          >
            {busy ? 'Triaging…' : 'Book and triage'}
          </button>

          {error && (
            <div style={{ marginTop: 12, color: '#b91c1c', fontSize: 13 }}>{error}</div>
          )}
          {resultBanner}
        </form>

        <div
          style={{
            flex: '2 1 520px',
            height: 700,
            border: '1px solid #e5e7eb',
            borderRadius: 12,
            overflow: 'hidden',
          }}
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            fitView
            proOptions={{ hideAttribution: false }}
          >
            <Background gap={16} color="#e5e7eb" />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
      </div>
    </div>
  )
}
