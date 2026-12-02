// data-room fork: independent room editor entry point.
import RoomManager from "@/components/rooms/manager";

export default function RoomPage({ params }: { params: { roomId: string } }) {
  return <RoomManager roomId={params.roomId} />;
}
