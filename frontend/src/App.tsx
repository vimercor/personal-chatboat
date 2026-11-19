/** Placeholder shell — Tasks 8-10 build the real UI on top of this foundation. */
export default function App() {
  return (
    <div className="flex h-screen">
      <aside
        className="w-64 shrink-0 border-r"
        style={{ backgroundColor: 'var(--sidebar)', borderColor: 'var(--edge)' }}
      >
        <div className="p-4" style={{ color: 'var(--ink-muted)' }}>
          sidebar
        </div>
      </aside>
      <main className="flex-1 flex items-center justify-center">
        <p style={{ color: 'var(--ink-faint)' }}>Personal Chatbot</p>
      </main>
    </div>
  )
}
