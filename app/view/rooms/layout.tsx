// data-room fork: public room routes share no branded viewer layout.
export { roomMetadata as metadata } from "@/lib/rooms/metadata";

export default function RoomViewLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
