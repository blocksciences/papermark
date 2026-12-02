// data-room fork: metadata boundary for the standalone room dashboard.
export { roomMetadata as metadata } from "@/lib/rooms/metadata";

export default function RoomLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
