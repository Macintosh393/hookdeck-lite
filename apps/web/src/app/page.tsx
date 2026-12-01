// "/" has nothing of its own: the events list is the home page.
import { redirect } from 'next/navigation';

export default function Home() {
  redirect('/events');
}
