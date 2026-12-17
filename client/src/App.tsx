import { Route, Routes } from 'react-router'
import { CallPage } from './pages/CallPage.tsx'
import { EndedPage } from './pages/EndedPage.tsx'
import { HomePage } from './pages/HomePage.tsx'
import { JoinPage } from './pages/JoinPage.tsx'
import { NotFoundPage } from './pages/NotFoundPage.tsx'

function App() {
  return (
    <Routes>
      <Route path="/" element={<HomePage />} />
      <Route path="/join/:token" element={<JoinPage />} />
      <Route path="/call" element={<CallPage />} />
      <Route path="/ended" element={<EndedPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  )
}

export default App
