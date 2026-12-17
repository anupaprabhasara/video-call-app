import { Link } from 'react-router'
import { Card } from '../components/Card.tsx'

export function NotFoundPage() {
  return (
    <Card title="Page not found">
      <Link className="button" to="/">
        Back to start
      </Link>
    </Card>
  )
}
