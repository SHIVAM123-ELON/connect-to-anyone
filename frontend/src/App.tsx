import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { io, type Socket } from "socket.io-client";
import {
  ArrowUpRight, Check, ChevronDown, Compass, Hash, Heart, Image, LockKeyhole, LogOut, MapPin,
  Flag, MessageCircle, MessageSquare, Mic, Pencil, Plus, RefreshCw, Reply, Search, Send, Share2, Shield, Shuffle, Sparkles,
  Trash2, Upload, Users, Video, MicOff, Camera, CameraOff, Phone, PhoneOff, Bell, X,
} from "lucide-react";
import { api } from "./api";

type User = {
  id: string;
  email: string | null;
  username: string;
  role: "USER" | "OWNER" | "TEAM";
  profile: {
    fullName: string; bio?: string; city?: string | null; state?: string | null;
    avatarUrl?: string | null; isPrivate?: boolean;
  } | null;
};
type Room = { id: string; name: string | null; _count: { members: number; messages: number } };
type Message = {
  id: string; content: string; senderId: string; conversationId: string; createdAt: string;
  editedAt?: string | null;
  deletedAt?: string | null;
  parentMessageId?: string | null;
  replyTo?: { id: string; content: string; sender: { username: string; profile: { fullName: string } | null } } | null;
  reactions?: { userId: string; emoji: string }[];
  attachments?: { id: string; mediaType: "IMAGE" | "VIDEO"; contentType: string; sizeBytes: number; url: string; thumbnailUrl: string | null }[];
  sender: { username: string; profile: { fullName: string } | null };
  voiceMedia?: { url: string; contentType: string; sizeBytes: number; durationSeconds?: number } | null;
};
type NotificationItem = {
  id: string;
  type: "MESSAGE" | "FOLLOW" | "POST_LIKE" | "POST_COMMENT" | "VIDEO_CALL" | "ANNOUNCEMENT";
  entityId: string | null;
  message: string | null;
  readAt: string | null;
  createdAt: string;
  actor: { id: string; username: string; profile: { fullName: string } | null } | null;
};
type IncomingVideoCall = {
  callId: string;
  conversationId: string;
  caller: { username: string; fullName: string };
};
type VideoCallState = {
  callId: string;
  conversationId: string;
  otherName: string;
  caller: boolean;
  status: "ringing" | "connecting" | "connected";
};
type SocketAck = { ok?: boolean; error?: string; call?: { id: string; conversationId: string } };
type Conversation = {
  id: string; type: "PRIVATE" | "PUBLIC"; name: string | null;
  members: { userId: string; lastReadAt: string | null; user: { username: string; profile: { fullName: string; avatarUrl: string | null } | null } }[];
  messages: { id: string; content: string; createdAt: string; senderId: string }[];
};
type SearchUser = {
  id: string; username: string;
  profile: { fullName: string; bio: string; city: string | null; state: string | null; avatarUrl: string | null } | null;
  isFollowing: boolean;
};
type ProfileData = {
  id: string;
  email: string | null;
  username: string;
  role: User["role"];
  profile: { fullName: string; bio: string; city: string | null; state: string | null; avatarUrl: string | null; isPrivate: boolean } | null;
  _count: { followers: number; following: number };
  isOnline: boolean;
};
type PublicProfileData = {
  id: string;
  username: string;
  profile: ProfileData["profile"];
  isPrivate: boolean;
  isFollowing: boolean;
  followerCount: number | null;
  followingCount: number | null;
  isOnline: boolean;
};
type FeedPost = {
  id: string;
  userId: string;
  caption: string;
  shareCount: number;
  createdAt: string;
  user: { username: string; profile: { fullName: string; avatarUrl: string | null } | null };
  media: { publicUrl: string; thumbnailUrl: string | null; contentType: string; mediaType: "IMAGE" | "VIDEO"; sizeBytes: number };
  isLiked: boolean;
  _count: { likes: number; comments: number };
};
type PostComment = {
  id: string;
  content: string;
  createdAt: string;
  user: { id: string; username: string; profile: { fullName: string; avatarUrl: string | null } | null };
};
type OwnerOverview = { users: number; activeUsers: number; onlineUsers: number; messages: number; publicRooms: number; privateConversations: number; openReports: number };
type OwnerUser = {
  id: string; email: string | null; username: string; role: string; disabledAt: string | null; createdAt: string;
  profile: { fullName: string } | null;
};
type ReportTarget = { targetType: "USER" | "POST"; targetId: string; label: string };
type OwnerReport = {
  id: string;
  targetType: "USER" | "POST";
  targetId: string;
  reason: string;
  details: string | null;
  status: "OPEN" | "RESOLVED" | "DISMISSED";
  resolutionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
  reporter: { id: string; username: string; profile: { fullName: string } | null };
  reportedUser: { id: string; username: string; role: string; disabledAt: string | null; profile: { fullName: string } | null } | null;
  post: { caption: string; createdAt: string; mediaType: "IMAGE" | "VIDEO"; contentType: string; previewUrl: string | null } | null;
};
type TeamRole = "MODERATOR" | "CONTENT_MANAGER" | "SUPPORT_MANAGER" | "ANALYST";
type TeamPermission = "REPORTS_REVIEW" | "CONTENT_MODERATE" | "USERS_SUSPEND" | "ANALYTICS_VIEW";
type TeamMemberData = {
  id: string;
  role: TeamRole;
  permissions: TeamPermission[];
  createdAt: string;
  user: { id: string; email: string | null; username: string; profile: { fullName: string } | null };
};
type TeamInvitationData = {
  id: string;
  email: string;
  role: TeamRole;
  permissions: TeamPermission[];
  createdAt: string;
  expiresAt: string;
};
const teamPermissionOptions: { value: TeamPermission; label: string }[] = [
  { value: "REPORTS_REVIEW", label: "Review reports" },
  { value: "CONTENT_MODERATE", label: "Remove reported posts" },
  { value: "USERS_SUSPEND", label: "Suspend user accounts" },
  { value: "ANALYTICS_VIEW", label: "View platform analytics" },
];

const API_ROOT = (import.meta.env.VITE_API_URL ?? "http://localhost:4000/api").replace(/\/api$/, "");
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
const notificationText = (notification: NotificationItem) => {
  const actor = notification.actor?.profile?.fullName ?? notification.actor?.username ?? "CONNECT TO ANYONE";
  switch (notification.type) {
    case "MESSAGE": return `${actor} sent you a message`;
    case "FOLLOW": return `${actor} started following you`;
    case "POST_LIKE": return `${actor} liked your post`;
    case "POST_COMMENT": return `${actor} commented on your post`;
    case "VIDEO_CALL": return `${actor} called you`;
    case "ANNOUNCEMENT": return "Platform announcement";
  }
};

export default function App() {
  const [token, setToken] = useState(() => {
    if (new URLSearchParams(window.location.search).has("reset_token")) {
      sessionStorage.removeItem("connect-token");
      return "";
    }
    return sessionStorage.getItem("connect-token") ?? "";
  });
  const [me, setMe] = useState<User | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [socket, setSocket] = useState<Socket | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "register" | "otp">("login");
  const [oauthCode] = useState(() => new URLSearchParams(window.location.search).get("oauth_code"));
  const [sharedPostId, setSharedPostId] = useState(() => new URLSearchParams(window.location.search).get("post") ?? "");
  const [teamInviteToken] = useState(() => new URLSearchParams(window.location.search).get("team_invite") ?? "");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [messageText, setMessageText] = useState("");
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editingMessageId, setEditingMessageId] = useState("");
  const [messageSearchOpen, setMessageSearchOpen] = useState(false);
  const [messageSearchQuery, setMessageSearchQuery] = useState("");
  const [messageSearchResults, setMessageSearchResults] = useState<Message[]>([]);
  const [messageSearchPerformed, setMessageSearchPerformed] = useState(false);
  const [messageSearchBusy, setMessageSearchBusy] = useState(false);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [voiceDraft, setVoiceDraft] = useState<File | null>(null);
  const [voiceDraftUrl, setVoiceDraftUrl] = useState("");
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [incomingVideoCall, setIncomingVideoCall] = useState<IncomingVideoCall | null>(null);
  const [videoCall, setVideoCall] = useState<VideoCallState | null>(null);
  const [callError, setCallError] = useState("");
  const [microphoneMuted, setMicrophoneMuted] = useState(false);
  const [cameraDisabled, setCameraDisabled] = useState(false);
  const [callBusy, setCallBusy] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [showNotifications, setShowNotifications] = useState(false);
  const [notificationError, setNotificationError] = useState("");
  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<SearchUser[]>([]);
  const [searchError, setSearchError] = useState("");
  const [followBusy, setFollowBusy] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const [mobilePanel, setMobilePanel] = useState(false);
  const [connectionState, setConnectionState] = useState<"connected" | "connecting" | "offline">("connecting");
  const [typingUserId, setTypingUserId] = useState("");
  const [ownerDashboard, setOwnerDashboard] = useState(false);
  const [profileDashboard, setProfileDashboard] = useState(false);
  const [feedDashboard, setFeedDashboard] = useState(Boolean(new URLSearchParams(window.location.search).get("post")));
  const [randomDashboard, setRandomDashboard] = useState(false);
  const [teamDashboard, setTeamDashboard] = useState(false);
  const [teamInviteMessage, setTeamInviteMessage] = useState("");
  const [profilePreview, setProfilePreview] = useState("");
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const selectedIdRef = useRef("");
  const recordingRef = useRef(false);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceContextRef = useRef<AudioContext | null>(null);
  const voiceProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const voiceSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const voiceChunksRef = useRef<Float32Array[]>([]);
  const recordingIntervalRef = useRef<number | null>(null);
  const recordingStartedAtRef = useRef(0);
  const stopRecordingRef = useRef<(() => void) | null>(null);
  const incomingVideoCallRef = useRef<IncomingVideoCall | null>(null);
  const callAttemptRef = useRef(0);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const activeCallRef = useRef<VideoCallState | null>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const iceServersRef = useRef<RTCIceServer[]>([]);
  const callBusyRef = useRef(false);
  const knownNotificationIdsRef = useRef(new Set<string>());
  const currentTokenRef = useRef(token);
  currentTokenRef.current = token;

  useEffect(() => { selectedIdRef.current = selectedId; }, [selectedId]);
  useEffect(() => {
    if (!voiceDraftUrl) return;
    return () => URL.revokeObjectURL(voiceDraftUrl);
  }, [voiceDraftUrl]);
  useEffect(() => () => {
    recordingRef.current = false;
    if (recordingIntervalRef.current !== null) window.clearInterval(recordingIntervalRef.current);
    voiceProcessorRef.current?.disconnect();
    voiceSourceRef.current?.disconnect();
    voiceStreamRef.current?.getTracks().forEach((track) => track.stop());
    const context = voiceContextRef.current;
    if (context && context.state !== "closed") void context.close();
  }, []);
  useEffect(() => {
    if (!sharedPostId || oauthCode) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("post");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, [oauthCode, sharedPostId]);
  useEffect(() => {
    if (!teamInviteToken) return;
    sessionStorage.setItem("connect-team-invite", teamInviteToken);
    const url = new URL(window.location.href);
    url.searchParams.delete("team_invite");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, [teamInviteToken]);

  const activeConversation = conversations.find((item) => item.id === selectedId);
  const activeRoom = rooms.find((item) => item.id === selectedId);
  const otherMember = activeConversation?.members.find((member) => member.userId !== me?.id);
  const activeName = activeRoom?.name ?? activeConversation?.name ??
    activeConversation?.members.find((member) => member.userId !== me?.id)?.user.profile?.fullName ?? "Choose a conversation";

  const loadWorkspace = useCallback(async (auth: string) => {
    const [roomData, conversationData] = await Promise.all([
      api<{ rooms: Room[] }>("/rooms", auth),
      api<{ conversations: Conversation[] }>("/conversations", auth),
    ]);
    setRooms(roomData.rooms);
    setConversations(conversationData.conversations);
    if (!selectedIdRef.current) {
      const firstConversation = conversationData.conversations[0];
      if (firstConversation) setSelectedId(firstConversation.id);
    }
  }, []);

  const loadNotifications = useCallback(async (auth: string) => {
    const result = await api<{ notifications: NotificationItem[]; unreadCount: number }>("/notifications", auth);
    if (auth !== currentTokenRef.current) return;
    knownNotificationIdsRef.current = new Set(result.notifications.map((item) => item.id));
    setNotifications(result.notifications);
    setUnreadNotifications(result.unreadCount);
    setNotificationError("");
  }, []);

  const markNotificationRead = async (notification: NotificationItem) => {
    if (notification.readAt) return;
    await api(`/notifications/${encodeURIComponent(notification.id)}/read`, token, { method: "PATCH" });
    const readAt = new Date().toISOString();
    setNotifications((current) => current.map((item) => item.id === notification.id ? { ...item, readAt } : item));
    setUnreadNotifications((count) => Math.max(0, count - 1));
  };

  const markAllNotificationsRead = async () => {
    try {
      const result = await api<{ markedRead: number }>("/notifications/read", token, { method: "PATCH" });
      const readAt = new Date().toISOString();
      setNotifications((current) => current.map((item) => item.readAt ? item : { ...item, readAt }));
      setUnreadNotifications((count) => Math.max(0, count - result.markedRead));
      setNotificationError("");
    } catch (cause) {
      setNotificationError(cause instanceof Error ? cause.message : "Could not mark notifications as read.");
    }
  };

  const openNotification = async (notification: NotificationItem) => {
    try {
      await markNotificationRead(notification);
      setShowNotifications(false);
      setNotificationError("");
      if ((notification.type === "MESSAGE" || notification.type === "VIDEO_CALL") && notification.entityId) {
        await loadWorkspace(token);
        setSelectedId(notification.entityId);
        setOwnerDashboard(false);
        setTeamDashboard(false);
        setProfileDashboard(false);
        setFeedDashboard(false);
        setRandomDashboard(false);
      } else if (notification.type === "POST_LIKE" || notification.type === "POST_COMMENT") {
        if (notification.entityId) setSharedPostId(notification.entityId);
        setFeedDashboard(true);
        setOwnerDashboard(false);
        setTeamDashboard(false);
        setProfileDashboard(false);
        setRandomDashboard(false);
      } else if (notification.type === "FOLLOW" && notification.actor) {
        setShowSearch(true);
        setProfilePreview(notification.actor.username);
      }
    } catch (cause) {
      setNotificationError(cause instanceof Error ? cause.message : "Could not open this notification.");
      setShowNotifications(true);
    }
  };

  useEffect(() => {
    if (!token) {
      setShowNotifications(false);
      setNotifications([]);
      setUnreadNotifications(0);
      knownNotificationIdsRef.current.clear();
      return;
    }
    void loadNotifications(token).catch((cause: unknown) => {
      setNotificationError(cause instanceof Error ? cause.message : "Could not load notifications.");
    });
  }, [token, loadNotifications]);

  useEffect(() => {
    if (!token) {
      if (!oauthCode) setLoading(false);
      return;
    }
    sessionStorage.setItem("connect-token", token);
    let active = true;
    Promise.all([
      api<{ user: User }>("/auth/me", token),
      loadWorkspace(token),
    ]).then(([result]) => {
      if (active) setMe(result.user);
    }).catch((cause: unknown) => {
      if (active) {
        sessionStorage.removeItem("connect-token");
        setToken("");
        setError(cause instanceof Error ? cause.message : "Could not load your account.");
      }
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [token, loadWorkspace, oauthCode]);

  useEffect(() => {
    const url = new URL(window.location.href);
    const oauthError = url.searchParams.get("oauth_error");
    if (!oauthCode) {
      if (oauthError) {
        window.history.replaceState(null, "", `${url.pathname}${url.hash}`);
        setError(oauthError === "cancelled" ? "Google sign-in was cancelled." : "Google sign-in failed. Please try again.");
      }
      return;
    }

    window.history.replaceState(null, "", `${url.pathname}${url.hash}`);
    api<{ token: string; user: User }>("/auth/google/exchange", undefined, {
      method: "POST",
      body: JSON.stringify({ code: oauthCode }),
    }).then((result) => {
      sessionStorage.setItem("connect-token", result.token);
      setToken(result.token);
      setMe(result.user);
      setError("");
    }).catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : "Google sign-in failed. Please try again.");
    }).finally(() => setLoading(false));
  }, [oauthCode]);

  useEffect(() => {
    if (!token || !me) return;
    const nextSocket = io(API_ROOT, { auth: { token }, transports: ["websocket", "polling"] });
    nextSocket.on("connect", () => {
      setConnectionState("connected");
      void loadNotifications(token).catch((cause: unknown) => {
        setNotificationError(cause instanceof Error ? cause.message : "Could not refresh notifications.");
      });
    });
    nextSocket.on("disconnect", () => setConnectionState("offline"));
    nextSocket.on("connect_error", () => setConnectionState("offline"));
    nextSocket.on("notification:new", (notification: NotificationItem) => {
      if (token !== currentTokenRef.current) return;
      if (!knownNotificationIdsRef.current.has(notification.id)) {
        knownNotificationIdsRef.current.add(notification.id);
        if (!notification.readAt) setUnreadNotifications((count) => count + 1);
      }
      setNotifications((current) => [
        notification,
        ...current.filter((item) => item.id !== notification.id),
      ].slice(0, 50));
    });
    nextSocket.on("notifications:refresh", () => {
      if (token !== currentTokenRef.current) return;
      void loadNotifications(token).catch((cause: unknown) => {
        setNotificationError(cause instanceof Error ? cause.message : "Could not refresh notifications.");
      });
    });
    nextSocket.on("message:new", (message: Message) => {
      if (selectedIdRef.current === message.conversationId) {
        setMessages((current) => current.some((item) => item.id === message.id) ? current : [...current, message]);
        nextSocket.emit("message:read", { conversationId: message.conversationId });
      }
      setConversations((current) => current.map((item) => item.id === message.conversationId
        ? { ...item, messages: [message] }
        : item));
    });
    nextSocket.on("message:updated", (message: Message) => {
      setMessages((current) => current.map((item) => item.id === message.id ? message : item));
      setConversations((current) => current.map((item) => item.id === message.conversationId &&
        item.messages[0]?.id === message.id
        ? { ...item, messages: [message] }
        : item));
    });
    nextSocket.on("message:deleted", (event: { messageId: string; content: string; deletedAt: string }) => {
      setMessages((current) => current.map((item) => item.id === event.messageId
        ? { ...item, content: event.content, deletedAt: event.deletedAt, attachments: [], voiceMedia: null, reactions: [] }
        : item).map((item) => item.replyTo?.id === event.messageId
          ? { ...item, replyTo: { ...item.replyTo, content: "Message deleted" } }
          : item));
      setConversations((current) => current.map((item) => item.messages[0]?.id === event.messageId
        ? { ...item, messages: [{ ...item.messages[0], content: event.content }] }
        : item));
    });
    nextSocket.on("message:reaction", (event: { messageId: string; userId: string; emoji: string; active: boolean }) => {
      setMessages((current) => current.map((item) => {
        if (item.id !== event.messageId) return item;
        const reactions = (item.reactions ?? []).filter((reaction) =>
          reaction.userId !== event.userId || reaction.emoji !== event.emoji);
        if (event.active) reactions.push({ userId: event.userId, emoji: event.emoji });
        return { ...item, reactions };
      }));
    });
    nextSocket.on("typing", (event: { conversationId: string; userId: string; active: boolean }) => {
      if (event.conversationId !== selectedIdRef.current) return;
      setTypingUserId(event.active ? event.userId : "");
    });
    nextSocket.on("message:read", (event: { conversationId: string; userId: string; readAt: string }) => {
      setConversations((current) => current.map((conversation) => conversation.id === event.conversationId
        ? {
          ...conversation,
          members: conversation.members.map((member) => member.userId === event.userId
            ? { ...member, lastReadAt: event.readAt }
            : member),
        }
        : conversation));
    });
    setSocket(nextSocket);
    return () => {
      nextSocket.disconnect();
      setSocket(null);
    };
  }, [token, me, loadWorkspace, loadNotifications]);

  useEffect(() => {
    const inviteToken = sessionStorage.getItem("connect-team-invite");
    if (!token || !me || !inviteToken) return;
    let active = true;
    api<{ member: { role: string; permissions: string[] } }>("/team/invitations/accept", token, {
      method: "POST",
      body: JSON.stringify({ token: inviteToken }),
    }).then(() => {
      if (!active) return;
      sessionStorage.removeItem("connect-team-invite");
      setMe((current) => current ? { ...current, role: "TEAM" } : current);
      setTeamInviteMessage("Team invitation accepted. Your assigned permissions are active.");
      setTeamDashboard(true);
    }).catch((cause: unknown) => {
      if (active) setTeamInviteMessage(cause instanceof Error ? cause.message : "Could not accept this team invitation.");
    });
    return () => { active = false; };
  }, [token, me]);

  useEffect(() => {
    if (!token || !selectedId) return;
    let active = true;
    setMessages([]);
    setTypingUserId("");
    setReplyTo(null);
    setEditingMessageId("");
    setMessageSearchOpen(false);
    setMessageSearchQuery("");
    setMessageSearchResults([]);
    setMessageSearchPerformed(false);
    api<{ messages: Message[] }>(`/conversations/${encodeURIComponent(selectedId)}/messages`, token)
      .then(({ messages: result }) => { if (active) setMessages(result); })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : "Could not load messages.");
      });
    if (activeRoom) socket?.emit("room:join", { conversationId: selectedId });
    else socket?.emit("conversation:join", { conversationId: selectedId });
    socket?.emit("message:read", { conversationId: selectedId });
    return () => { active = false; };
  }, [token, selectedId, activeRoom, socket]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  const chooseUser = async (user: SearchUser) => {
    if (!token) return;
    try {
      const result = await api<{ conversationId: string }>("/conversations/direct", token, {
        method: "POST",
        body: JSON.stringify({ userId: user.id }),
      });
      await loadWorkspace(token);
      setSelectedId(result.conversationId);
      setSearchResults([]);
      setSearch("");
      setShowSearch(false);
      setMobilePanel(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start conversation.");
    }
  };

  const searchUsers = async (value: string) => {
    setSearch(value);
    setProfilePreview("");
    setSearchError("");
    if (!token || value.trim().length < 2) {
      setSearchResults([]);
      return;
    }
    try {
      const result = await api<{ users: SearchUser[] }>(`/users/search?q=${encodeURIComponent(value.trim())}`, token);
      setSearchResults(result.users);
    } catch (cause) {
      setSearchError(cause instanceof Error ? cause.message : "Search failed.");
    }
  };

  const toggleFollow = async (user: SearchUser) => {
    if (followBusy) return;
    setFollowBusy(user.id);
    setSearchError("");
    try {
      await api(`/users/${encodeURIComponent(user.id)}/follow`, token, {
        method: user.isFollowing ? "DELETE" : "POST",
      });
      setSearchResults((current) => current.map((item) => item.id === user.id
        ? { ...item, isFollowing: !user.isFollowing }
        : item));
    } catch (cause) {
      setSearchError(cause instanceof Error ? cause.message : "Could not update follow status.");
    } finally {
      setFollowBusy("");
    }
  };

  const sendMessage = async () => {
    const content = messageText.trim();
    if (!content || !selectedId) return;
    if (editingMessageId) {
      try {
        const result = await api<{ message: Message }>(`/messages/${encodeURIComponent(editingMessageId)}`, token, {
          method: "PATCH",
          body: JSON.stringify({ content }),
        });
        setMessages((current) => current.map((item) => item.id === result.message.id ? result.message : item));
        setEditingMessageId("");
        setMessageText("");
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not edit this message.");
      }
      return;
    }
    if (!socket?.connected) return;
    socket.emit("message:send", {
      conversationId: selectedId,
      content,
      ...(replyTo ? { parentMessageId: replyTo.id } : {}),
    }, (result: { error?: string; message?: Message }) => {
      if (result?.error) setError(result.error);
      else {
        const sentMessage = result?.message;
        if (sentMessage) {
          setMessages((current) => current.some((item) => item.id === sentMessage.id)
            ? current
            : [...current, sentMessage]);
        }
        setMessageText("");
        setReplyTo(null);
      }
    });
  };

  const beginMessageEdit = (message: Message) => {
    setEditingMessageId(message.id);
    setReplyTo(null);
    setMessageText(message.content);
    setError("");
  };

  const deleteMessage = async (message: Message) => {
    if (!window.confirm("Delete this message for everyone in the conversation?")) return;
    setError("");
    try {
      await api(`/messages/${encodeURIComponent(message.id)}`, token, { method: "DELETE" });
      setMessages((current) => current.map((item) => item.id === message.id
        ? { ...item, content: "Message deleted", deletedAt: new Date().toISOString(), attachments: [], voiceMedia: null, reactions: [] }
        : item));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete this message.");
    }
  };

  const toggleMessageReaction = async (message: Message, emoji: string) => {
    const active = !(message.reactions ?? []).some((reaction) => reaction.userId === me?.id && reaction.emoji === emoji);
    try {
      await api(`/messages/${encodeURIComponent(message.id)}/reactions`, token, {
        method: "PUT",
        body: JSON.stringify({ emoji, active }),
      });
      setMessages((current) => current.map((item) => {
        if (item.id !== message.id || !me) return item;
        const reactions = (item.reactions ?? []).filter((reaction) =>
          reaction.userId !== me.id || reaction.emoji !== emoji);
        if (active) reactions.push({ userId: me.id, emoji });
        return { ...item, reactions };
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update this reaction.");
    }
  };

  const searchMessages = async (event: FormEvent) => {
    event.preventDefault();
    const query = messageSearchQuery.trim();
    if (!query || !selectedId) return;
    setMessageSearchBusy(true);
    setMessageSearchPerformed(true);
    setError("");
    try {
      const result = await api<{ messages: Message[] }>(
        `/conversations/${encodeURIComponent(selectedId)}/messages/search?q=${encodeURIComponent(query)}`,
        token,
      );
      setMessageSearchResults(result.messages);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not search this conversation.");
    } finally {
      setMessageSearchBusy(false);
    }
  };

  const sendAttachment = async (file: File) => {
    if (!selectedId || attachmentBusy) return;
    setAttachmentBusy(true);
    setError("");
    const data = new FormData();
    data.append("file", file);
    data.append("caption", messageText.trim());
    if (replyTo) data.append("parentMessageId", replyTo.id);
    try {
      const result = await api<{ message: Message }>(
        `/conversations/${encodeURIComponent(selectedId)}/attachments`,
        token,
        { method: "POST", body: data },
      );
      setMessages((current) => current.some((message) => message.id === result.message.id)
        ? current
        : [...current, result.message]);
      setMessageText("");
      setReplyTo(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send this attachment.");
    } finally {
      if (attachmentInputRef.current) attachmentInputRef.current.value = "";
      setAttachmentBusy(false);
    }
  };

  const startVoiceRecording = async () => {
    if (recordingVoice || voiceBusy || voiceDraft) return;
    setError("");
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      setError("Voice recording is not supported by this browser.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const context = new AudioContext({ sampleRate: 16_000 });
      await context.resume();
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(4096, 1, 1);
      voiceChunksRef.current = [];
      processor.onaudioprocess = (event) => {
        const output = event.outputBuffer.getChannelData(0);
        output.fill(0);
        if (!recordingRef.current) return;
        voiceChunksRef.current.push(new Float32Array(event.inputBuffer.getChannelData(0)));
      };
      source.connect(processor);
      processor.connect(context.destination);
      voiceStreamRef.current = stream;
      voiceContextRef.current = context;
      voiceSourceRef.current = source;
      voiceProcessorRef.current = processor;
      recordingStartedAtRef.current = Date.now();
      recordingRef.current = true;
      setRecordingSeconds(0);
      setRecordingVoice(true);
      recordingIntervalRef.current = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - recordingStartedAtRef.current) / 1000);
        setRecordingSeconds(Math.min(60, elapsed));
        if (elapsed >= 60) stopRecordingRef.current?.();
      }, 250);
    } catch (cause) {
      voiceStreamRef.current?.getTracks().forEach((track) => track.stop());
      const message = cause instanceof DOMException && cause.name === "NotAllowedError"
        ? "Allow microphone access in your browser to record a voice message."
        : cause instanceof Error ? cause.message : "Could not start microphone recording.";
      setError(message);
    }
  };

  const stopVoiceRecording = () => {
    if (!recordingRef.current) return;
    recordingRef.current = false;
    setRecordingVoice(false);
    if (recordingIntervalRef.current !== null) {
      window.clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = null;
    }
    voiceProcessorRef.current?.disconnect();
    voiceSourceRef.current?.disconnect();
    voiceStreamRef.current?.getTracks().forEach((track) => track.stop());
    const context = voiceContextRef.current;
    voiceProcessorRef.current = null;
    voiceSourceRef.current = null;
    voiceStreamRef.current = null;
    voiceContextRef.current = null;
    if (context && context.state !== "closed") void context.close();

    try {
      const wav = encodeMonoWav(voiceChunksRef.current, context?.sampleRate ?? 16_000);
      voiceChunksRef.current = [];
      if (wav.size <= 44) {
        setError("No audio was captured. Check microphone access and try again.");
        return;
      }
      const duration = Math.round((wav.size - 44) / 32_000);
      setRecordingSeconds(duration);
      setVoiceDraft(new File([wav], `voice-message-${Date.now()}.wav`, { type: "audio/wav" }));
      setVoiceDraftUrl(URL.createObjectURL(wav));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not prepare this voice recording.");
    }
  };
  stopRecordingRef.current = stopVoiceRecording;

  const cancelVoiceDraft = () => {
    setVoiceDraft(null);
    setVoiceDraftUrl("");
    setRecordingSeconds(0);
  };

  const sendVoiceMessage = async () => {
    if (!voiceDraft || !selectedId || voiceBusy) return;
    setVoiceBusy(true);
    setError("");
    const data = new FormData();
    data.append("file", voiceDraft);
    if (replyTo) data.append("parentMessageId", replyTo.id);
    try {
      const result = await api<{ message: Message }>(
        `/conversations/${encodeURIComponent(selectedId)}/voice`,
        token,
        { method: "POST", body: data },
      );
      setMessages((current) => current.some((message) => message.id === result.message.id)
        ? current
        : [...current, result.message]);
      setConversations((current) => current.map((conversation) => conversation.id === selectedId
        ? { ...conversation, messages: [{ id: result.message.id, content: "Voice message", createdAt: result.message.createdAt, senderId: result.message.senderId }] }
        : conversation));
      setReplyTo(null);
      cancelVoiceDraft();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send this voice message.");
    } finally {
      setVoiceBusy(false);
    }
  };

  const setActiveVideoCall = (next: VideoCallState | null) => {
    activeCallRef.current = next;
    setVideoCall(next);
  };

  const stopVideoCallMedia = () => {
    peerConnectionRef.current?.close();
    peerConnectionRef.current = null;
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
    remoteStreamRef.current = null;
    pendingIceRef.current = [];
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    setActiveVideoCall(null);
    setMicrophoneMuted(false);
    setCameraDisabled(false);
  };

  const updateIncomingVideoCall = (call: IncomingVideoCall | null) => {
    incomingVideoCallRef.current = call;
    setIncomingVideoCall(call);
  };

  useEffect(() => () => {
    callAttemptRef.current += 1;
    peerConnectionRef.current?.close();
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    localStreamRef.current = null;
  }, []);

  const emitCallRequest = (event: string, payload: object) => new Promise<SocketAck>((resolve, reject) => {
    if (!socket?.connected) {
      reject(new Error("Reconnect to the chat before starting a call."));
      return;
    }
    socket.timeout(10_000).emit(event, payload, (timeoutError: Error | null, result: SocketAck) => {
      if (timeoutError) {
        reject(new Error("The call server did not respond. Please try again."));
      } else if (result?.error) {
        reject(new Error(result.error));
      } else {
        resolve(result ?? {});
      }
    });
  });

  const createCallPeerConnection = (callId: string) => {
    if (peerConnectionRef.current) return peerConnectionRef.current;
    const peer = new RTCPeerConnection({ iceServers: iceServersRef.current });
    peerConnectionRef.current = peer;
    const localStream = localStreamRef.current;
    if (!localStream) throw new Error("Camera and microphone are not ready.");
    localStream.getTracks().forEach((track) => peer.addTrack(track, localStream));
    peer.onicecandidate = (event) => {
      if (event.candidate) socket?.emit("call:ice-candidate", {
        callId,
        candidate: event.candidate.toJSON(),
      });
    };
    peer.ontrack = (event) => {
      const [stream] = event.streams;
      if (stream) {
        remoteStreamRef.current = stream;
        if (remoteVideoRef.current) remoteVideoRef.current.srcObject = stream;
      }
    };
    peer.onconnectionstatechange = () => {
      const current = activeCallRef.current;
      if (current?.callId !== callId) return;
      if (peer.connectionState === "connected") {
        setActiveVideoCall({ ...current, status: "connected" });
      } else if (peer.connectionState === "failed") {
        setCallError("Video call connection failed. Check your network and TURN configuration.");
        socket?.emit("call:end", { callId });
        stopVideoCallMedia();
      }
    };
    return peer;
  };

  const applyQueuedIceCandidates = async (peer: RTCPeerConnection) => {
    const queued = pendingIceRef.current;
    pendingIceRef.current = [];
    for (const candidate of queued) await peer.addIceCandidate(candidate);
  };

  const startVideoCall = async () => {
    if (callBusyRef.current || incomingVideoCallRef.current || !token || !socket?.connected || activeConversation?.type !== "PRIVATE" || !otherMember) {
      setCallError("Video calls are available in connected one-to-one conversations only.");
      return;
    }
    const attempt = ++callAttemptRef.current;
    callBusyRef.current = true;
    setCallBusy(true);
    setCallError("");
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("This browser does not support camera and microphone access.");
      }
      const media = await navigator.mediaDevices.getUserMedia({ audio: true, video: { facingMode: "user" } });
      if (attempt !== callAttemptRef.current) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      localStreamRef.current = media;
      const config = await api<{ iceServers: RTCIceServer[] }>("/rtc/ice-servers", token);
      if (attempt !== callAttemptRef.current) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      iceServersRef.current = config.iceServers;
      const result = await emitCallRequest("call:start", { conversationId: selectedId });
      if (!result.call) throw new Error("The call could not be started.");
      if (attempt !== callAttemptRef.current) {
        socket?.emit("call:end", { callId: result.call.id });
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      setActiveVideoCall({
        callId: result.call.id,
        conversationId: result.call.conversationId,
        otherName: otherMember.user.profile?.fullName ?? otherMember.user.username,
        caller: true,
        status: "ringing",
      });
    } catch (cause) {
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
      setCallError(cause instanceof Error
        ? cause.name === "NotAllowedError"
          ? "Allow camera and microphone access to start a video call."
          : cause.message
        : "Could not start the video call.");
    } finally {
      callBusyRef.current = false;
      setCallBusy(false);
    }
  };

  const answerVideoCall = async () => {
    const incoming = incomingVideoCallRef.current;
    if (callBusyRef.current || !incoming || !token) return;
    const attempt = ++callAttemptRef.current;
    callBusyRef.current = true;
    setCallBusy(true);
    setCallError("");
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("This browser does not support camera and microphone access.");
      }
      const media = await navigator.mediaDevices.getUserMedia({ audio: true, video: { facingMode: "user" } });
      if (attempt !== callAttemptRef.current || incomingVideoCallRef.current?.callId !== incoming.callId) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      localStreamRef.current = media;
      const config = await api<{ iceServers: RTCIceServer[] }>("/rtc/ice-servers", token);
      if (attempt !== callAttemptRef.current || incomingVideoCallRef.current?.callId !== incoming.callId) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      iceServersRef.current = config.iceServers;
      updateIncomingVideoCall(null);
      setActiveVideoCall({
        callId: incoming.callId,
        conversationId: incoming.conversationId,
        otherName: incoming.caller.fullName,
        caller: false,
        status: "connecting",
      });
      await emitCallRequest("call:accept", { callId: incoming.callId });
    } catch (cause) {
      stopVideoCallMedia();
      if (attempt === callAttemptRef.current && !activeCallRef.current) updateIncomingVideoCall(incoming);
      setCallError(cause instanceof Error
        ? cause.name === "NotAllowedError"
          ? "Allow camera and microphone access to answer the call."
          : cause.message
        : "Could not answer the call.");
    } finally {
      callBusyRef.current = false;
      setCallBusy(false);
    }
  };

  const rejectVideoCall = async () => {
    const incoming = incomingVideoCallRef.current;
    if (callBusyRef.current || !incoming) return;
    const attempt = ++callAttemptRef.current;
    callBusyRef.current = true;
    setCallBusy(true);
    try {
      await emitCallRequest("call:reject", { callId: incoming.callId });
      if (attempt === callAttemptRef.current) updateIncomingVideoCall(null);
      setCallError("");
    } catch (cause) {
      setCallError(cause instanceof Error ? cause.message : "Could not reject the call.");
    } finally {
      callBusyRef.current = false;
      setCallBusy(false);
    }
  };

  const endVideoCall = async () => {
    const call = activeCallRef.current;
    if (call) {
      try {
        await emitCallRequest("call:end", { callId: call.callId });
      } catch (cause) {
        setCallError(cause instanceof Error ? cause.message : "The call ended locally; server notification failed.");
      }
    }
    stopVideoCallMedia();
  };

  const sendVideoOffer = async (callId: string) => {
    try {
      const peer = createCallPeerConnection(callId);
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      if (!peer.localDescription) throw new Error("The browser could not create a call offer.");
      await emitCallRequest("call:offer", { callId, description: peer.localDescription });
      const current = activeCallRef.current;
      if (current?.callId === callId) setActiveVideoCall({ ...current, status: "connecting" });
    } catch (cause) {
      setCallError(cause instanceof Error ? cause.message : "Could not connect the call.");
      socket?.emit("call:end", { callId });
      stopVideoCallMedia();
    }
  };

  useEffect(() => {
    if (localVideoRef.current && localStreamRef.current) localVideoRef.current.srcObject = localStreamRef.current;
    if (remoteVideoRef.current && remoteStreamRef.current) remoteVideoRef.current.srcObject = remoteStreamRef.current;
  }, [videoCall]);

  useEffect(() => {
    if (!socket) return;
    const onIncomingCall = (call: IncomingVideoCall) => {
      if (!activeCallRef.current) {
        updateIncomingVideoCall(call);
        setCallError("");
      } else {
        socket.emit("call:reject", { callId: call.callId });
      }
    };
    const onAccepted = (event: { callId: string }) => {
      const call = activeCallRef.current;
      if (call?.callId === event.callId && call.caller) void sendVideoOffer(event.callId);
    };
    const onOffer = (event: { callId: string; description: RTCSessionDescriptionInit }) => {
      if (activeCallRef.current?.callId !== event.callId || activeCallRef.current.caller) return;
      void (async () => {
        try {
          const peer = createCallPeerConnection(event.callId);
          await peer.setRemoteDescription(event.description);
          await applyQueuedIceCandidates(peer);
          const answer = await peer.createAnswer();
          await peer.setLocalDescription(answer);
          if (!peer.localDescription) throw new Error("The browser could not create a call answer.");
          await emitCallRequest("call:answer", { callId: event.callId, description: peer.localDescription });
        } catch (cause) {
          setCallError(cause instanceof Error ? cause.message : "Could not answer the video connection.");
          socket.emit("call:end", { callId: event.callId });
          stopVideoCallMedia();
        }
      })();
    };
    const onAnswer = (event: { callId: string; description: RTCSessionDescriptionInit }) => {
      if (activeCallRef.current?.callId !== event.callId || !activeCallRef.current.caller) return;
      void (async () => {
        try {
          const peer = peerConnectionRef.current;
          if (!peer) throw new Error("The call connection is no longer available.");
          await peer.setRemoteDescription(event.description);
          await applyQueuedIceCandidates(peer);
        } catch (cause) {
          setCallError(cause instanceof Error ? cause.message : "Could not complete the video connection.");
          socket.emit("call:end", { callId: event.callId });
          stopVideoCallMedia();
        }
      })();
    };
    const onIceCandidate = (event: { callId: string; candidate: RTCIceCandidateInit }) => {
      if (activeCallRef.current?.callId !== event.callId) return;
      const peer = peerConnectionRef.current;
      if (peer?.remoteDescription) {
        void peer.addIceCandidate(event.candidate).catch((cause: unknown) => {
          setCallError(cause instanceof Error ? cause.message : "Could not add a network candidate.");
        });
      } else {
        pendingIceRef.current.push(event.candidate);
      }
    };
    const finishCall = (event: { callId: string }) => {
      if (activeCallRef.current?.callId === event.callId) stopVideoCallMedia();
      if (incomingVideoCallRef.current?.callId === event.callId) {
        callAttemptRef.current += 1;
        updateIncomingVideoCall(null);
      }
    };
    const onRejected = (event: { callId: string }) => {
      finishCall(event);
      setCallError("The other person declined the call.");
    };
    const onMissed = (event: { callId: string }) => {
      finishCall(event);
      setCallError("This call was not answered.");
    };
    const onEnded = (event: { callId: string; endedBy?: string; reason?: string }) => {
      finishCall(event);
      if (event.reason === "blocked") setCallError("The call ended because a participant blocked the other.");
      else if (event.endedBy && event.endedBy !== me?.id) setCallError("The other person ended the call.");
    };
    const onSocketDisconnect = () => {
      callAttemptRef.current += 1;
      updateIncomingVideoCall(null);
      if (activeCallRef.current) {
        stopVideoCallMedia();
        setCallError("The real-time connection was lost and the call ended.");
      }
    };
    socket.on("call:incoming", onIncomingCall);
    socket.on("call:accepted", onAccepted);
    socket.on("call:offer", onOffer);
    socket.on("call:answer", onAnswer);
    socket.on("call:ice-candidate", onIceCandidate);
    socket.on("call:rejected", onRejected);
    socket.on("call:missed", onMissed);
    socket.on("call:ended", onEnded);
    socket.on("disconnect", onSocketDisconnect);
    return () => {
      socket.off("call:incoming", onIncomingCall);
      socket.off("call:accepted", onAccepted);
      socket.off("call:offer", onOffer);
      socket.off("call:answer", onAnswer);
      socket.off("call:ice-candidate", onIceCandidate);
      socket.off("call:rejected", onRejected);
      socket.off("call:missed", onMissed);
      socket.off("call:ended", onEnded);
      socket.off("disconnect", onSocketDisconnect);
    };
  }, [socket, me, token]);

  const joinRoom = async (room: Room) => {
    if (!token) return;
    try {
      await api(`/rooms/${encodeURIComponent(room.id)}/join`, token, { method: "POST" });
      socket?.emit("room:join", { conversationId: room.id });
      setSelectedId(room.id);
      setMobilePanel(false);
      await loadWorkspace(token);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not join this room.");
    }
  };

  const logout = async () => {
    try {
      await api("/auth/logout", token, { method: "POST" });
    } catch {
      // Clear the local credential even when the network is unavailable.
    }
    sessionStorage.removeItem("connect-token");
    callAttemptRef.current += 1;
    updateIncomingVideoCall(null);
    const activeCall = activeCallRef.current;
    if (activeCall) socket?.emit("call:end", { callId: activeCall.callId });
    stopVideoCallMedia();
    setToken("");
    setMe(null);
    setSocket(null);
    setMessages([]);
    setConversations([]);
    setSelectedId("");
    selectedIdRef.current = "";
  };

  const visibleRooms = useMemo(() => rooms.slice(0, 8), [rooms]);

  if (loading) return <div className="loading-screen"><div className="brand-mark"><MessageCircle size={24} /></div><span>Getting your space ready...</span></div>;

  if (!me) {
    return <AuthScreen mode={authMode} setMode={setAuthMode} onSuccess={(value, user) => {
      sessionStorage.setItem("connect-token", value);
      setToken(value);
      setMe(user);
      setError("");
    }} error={error} clearError={() => setError("")} />;
  }

  return (
    <div className="app-shell">
      {mobilePanel && <button className="mobile-backdrop" aria-label="Close navigation" onClick={() => setMobilePanel(false)} />}
      <aside className={`sidebar ${mobilePanel ? "sidebar-open" : ""}`}>
        <div className="brand">
          <div className="brand-mark"><MessageCircle size={21} strokeWidth={2.5} /></div>
          <div><strong>connect<span>.</span></strong><small>Meet. Chat. Share.</small></div>
          <button className="icon-btn sidebar-close" onClick={() => setMobilePanel(false)} aria-label="Close menu"><X size={18} /></button>
        </div>
        <button className="discover-btn" onClick={() => setShowSearch(true)}><Compass size={18} /> Discover people <ArrowUpRight size={15} /></button>
        <div className="nav-section">
          <div className="section-label"><span>YOUR SPACE</span></div>
          <button className={`nav-item ${!ownerDashboard && !profileDashboard && !feedDashboard && !randomDashboard && !teamDashboard ? "active" : ""}`} onClick={() => { setOwnerDashboard(false); setProfileDashboard(false); setFeedDashboard(false); setRandomDashboard(false); setTeamDashboard(false); }}><MessageCircle size={18} /><span>Messages</span><span className="nav-count">{conversations.length}</span></button>
          <button className={`nav-item ${feedDashboard ? "active" : ""}`} onClick={() => { setOwnerDashboard(false); setProfileDashboard(false); setFeedDashboard(true); setRandomDashboard(false); setTeamDashboard(false); setMobilePanel(false); }}><Image size={18} /><span>Feed</span></button>
          <button className={`nav-item ${randomDashboard ? "active" : ""}`} onClick={() => { setOwnerDashboard(false); setProfileDashboard(false); setFeedDashboard(false); setRandomDashboard(true); setTeamDashboard(false); setMobilePanel(false); }}><Shuffle size={18} /><span>Random connect</span></button>
          <button className={`nav-item ${profileDashboard ? "active" : ""}`} onClick={() => { setOwnerDashboard(false); setProfileDashboard(true); setFeedDashboard(false); setRandomDashboard(false); setTeamDashboard(false); setMobilePanel(false); }}><Users size={18} /><span>My profile</span></button>
          {me.role === "OWNER" && <button className={`nav-item ${ownerDashboard ? "active" : ""}`} onClick={() => { setOwnerDashboard(true); setProfileDashboard(false); setRandomDashboard(false); setTeamDashboard(false); }}><Shield size={18} /><span>Owner dashboard</span></button>}
          {me.role === "TEAM" && <button className={`nav-item ${teamDashboard ? "active" : ""}`} onClick={() => { setTeamDashboard(true); setOwnerDashboard(false); setProfileDashboard(false); setFeedDashboard(false); setRandomDashboard(false); setMobilePanel(false); }}><Shield size={18} /><span>Team workspace</span></button>}
        </div>
        <div className="nav-section room-section">
          <div className="section-label"><span>PUBLIC ROOMS</span><button className="tiny-add" aria-label="Refresh rooms" onClick={() => void loadWorkspace(token)}><RefreshCw size={14} /></button></div>
          {visibleRooms.map((room) => (
            <button key={room.id} className={`room-link ${selectedId === room.id ? "room-active" : ""}`} onClick={() => void joinRoom(room)}>
              <Hash size={16} /><span>{room.name ?? "Public room"}</span><small>{room._count.members}</small>
            </button>
          ))}
          {visibleRooms.length === 0 && <p className="empty-sidebar">No public rooms yet.</p>}
        </div>
        <div className="sidebar-bottom">
          <div className="upgrade-card"><span className="upgrade-icon"><Sparkles size={16} /></span><strong>Good things start here</strong><p>Find someone new to talk to today.</p><button onClick={() => setShowSearch(true)}>Explore people <ArrowUpRight size={14} /></button></div>
          <div className="account-row">
            <Avatar name={me.profile?.fullName ?? me.username} photoUrl={me.profile?.avatarUrl ?? undefined} />
            <div className="account-info"><strong>{me.profile?.fullName ?? me.username}</strong><span>@{me.username}</span></div>
            <button className="icon-btn" onClick={() => void logout()} title="Sign out" aria-label="Sign out"><LogOut size={17} /></button>
          </div>
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <button className="icon-btn mobile-menu" onClick={() => setMobilePanel(true)} aria-label="Open navigation"><MessageCircle size={20} /></button>
          <div className="breadcrumb"><span>{ownerDashboard || teamDashboard ? "Platform" : profileDashboard ? "Account" : feedDashboard ? "Community" : randomDashboard ? "Meet someone" : "Messages"}</span><ChevronDown size={14} /><strong>{ownerDashboard ? "Owner dashboard" : teamDashboard ? "Team workspace" : profileDashboard ? "My profile" : feedDashboard ? "Feed" : randomDashboard ? "Random connect" : activeName}</strong></div>
          <div className="topbar-actions">
            <div className={`connection-status ${connectionState}`}><i />{connectionState === "connected" ? "Connected" : connectionState === "connecting" ? "Connecting" : "Offline"}</div>
            <div className="notification-menu">
              <button
                className="icon-btn notification-btn"
                onClick={() => setShowNotifications((show) => !show)}
                aria-label={`Notifications${unreadNotifications ? `, ${unreadNotifications} unread` : ""}`}
                aria-expanded={showNotifications}
                title="Notifications"
              >
                <Bell size={18} />
                {unreadNotifications > 0 && <span className="notification-count">{unreadNotifications > 99 ? "99+" : unreadNotifications}</span>}
              </button>
              {showNotifications && <section className="notification-panel" aria-label="Notifications">
                <header className="notification-panel-heading">
                  <div><strong>Notifications</strong><small>{unreadNotifications ? `${unreadNotifications} unread` : "You're all caught up"}</small></div>
                  <button disabled={unreadNotifications === 0} onClick={() => void markAllNotificationsRead()}>Mark all read</button>
                </header>
                {notificationError && <p className="notification-panel-error" role="alert">{notificationError}</p>}
                <div className="notification-list">
                  {notifications.map((notification) => <button
                    key={notification.id}
                    className={`notification-item ${notification.readAt ? "" : "notification-unread"}`}
                    onClick={() => void openNotification(notification)}
                  >
                    {notification.actor
                      ? <Avatar name={notification.actor.profile?.fullName ?? notification.actor.username} small />
                      : <span className="notification-system-avatar"><Bell size={14} /></span>}
                    <span className="notification-copy">
                      <strong>{notificationText(notification)}</strong>
                      {notification.type === "ANNOUNCEMENT" && notification.message && <small>{notification.message}</small>}
                      <time>{formatTime(notification.createdAt)}</time>
                    </span>
                    {!notification.readAt && <i aria-label="Unread" />}
                  </button>)}
                  {notifications.length === 0 && !notificationError && <p className="notification-empty">No notifications yet. New activity will show up here.</p>}
                </div>
              </section>}
            </div>
            <Avatar name={me.profile?.fullName ?? me.username} photoUrl={me.profile?.avatarUrl ?? undefined} />
          </div>
        </header>

        {teamInviteMessage && <div className="team-invite-notice" role="status">{teamInviteMessage}<button onClick={() => setTeamInviteMessage("")} aria-label="Dismiss"><X size={14} /></button></div>}
        {ownerDashboard && me.role === "OWNER" ? <OwnerDashboard token={token} /> : teamDashboard && me.role === "TEAM" ? <TeamDashboard token={token} /> : profileDashboard ? <ProfilePanel token={token} user={me} onSaved={setMe} /> : feedDashboard ? <FeedPanel token={token} user={me} sharedPostId={sharedPostId} onDiscover={() => setShowSearch(true)} onReport={(target) => setReportTarget(target)} /> : randomDashboard ? <RandomConnectPanel token={token} socket={socket} onOpenConversation={async (conversationId) => {
          await loadWorkspace(token);
          setSelectedId(conversationId);
          setRandomDashboard(false);
          setOwnerDashboard(false);
          setProfileDashboard(false);
          setFeedDashboard(false);
        }} /> : <div className="workspace">
          <section className="chat-list-panel">
            <div className="panel-heading"><div><p className="eyebrow">YOUR INBOX</p><h1>Messages <span>{conversations.length}</span></h1></div><button className="new-chat-btn" title="Start a conversation" onClick={() => setShowSearch(true)}><Plus size={18} /></button></div>
            <button className="inbox-search" onClick={() => setShowSearch(true)}><Search size={16} /><span>Search or start a chat</span></button>
            <div className="chat-list">
              <div className="chat-list-label">RECENT</div>
              {conversations.map((conversation) => {
                const other = conversation.members.find((member) => member.userId !== me.id);
                const name = conversation.type === "PUBLIC" ? conversation.name ?? "Public room" : other?.user.profile?.fullName ?? other?.user.username ?? "Conversation";
                const preview = conversation.messages[0]?.content ?? "Start a conversation";
                return (
                  <button key={conversation.id} className={`chat-item ${selectedId === conversation.id ? "chat-item-active" : ""}`} onClick={() => { setSelectedId(conversation.id); setMobilePanel(false); }}>
                    <Avatar name={name} photoUrl={other?.user.profile?.avatarUrl ?? undefined} />
                    <span className="chat-item-copy"><strong>{name}</strong><small>{preview}</small></span>
                    <span className="chat-meta"><small>{conversation.messages[0] ? formatTime(conversation.messages[0].createdAt) : ""}</small>{conversation.type === "PUBLIC" && <Hash size={13} />}</span>
                  </button>
                );
              })}
              {typingUserId && <div className="typing-indicator">{activeName} is typing<span>...</span></div>}
              {conversations.length === 0 && <div className="list-empty"><div className="empty-icon"><MessageCircle size={19} /></div><strong>Your inbox is quiet</strong><p>Join a public room or find someone to say hello.</p><button onClick={() => setShowSearch(true)}>Find people <ArrowUpRight size={14} /></button></div>}
            </div>
            <div className="online-note"><span>Welcome to a kinder corner of the internet.</span></div>
          </section>

          <section className="conversation-panel">
            {selectedId ? (
              <>
                <div className="conversation-header">
                  <Avatar name={activeName} photoUrl={activeConversation?.members.find((member) => member.userId !== me.id)?.user.profile?.avatarUrl ?? undefined} />
                  <div className="conversation-person"><strong>{activeName}</strong><span>{activeRoom ? `${activeRoom._count.members} members · public room` : activeConversation?.type === "PRIVATE" ? "Private conversation" : "Ready when you are"}</span></div>
                  <button className="conversation-search-btn" title="Search messages" aria-label="Search messages" onClick={() => { setMessageSearchOpen((open) => !open); setMessageSearchResults([]); setMessageSearchQuery(""); setMessageSearchPerformed(false); }}><Search size={17} /></button>
                  {activeConversation?.type === "PRIVATE" && <button
                    className="video-call-btn"
                    disabled={!socket?.connected || !!videoCall || !!incomingVideoCall || callBusy}
                    onClick={() => void startVideoCall()}
                    aria-label={`Start video call with ${activeName}`}
                    title="Start a video call"
                  ><Video size={17} /><span>Call</span></button>}
                </div>
                <div className="message-scroll" ref={listRef}>
                  {messageSearchOpen && <section className="message-search-panel" aria-label="Search conversation messages">
                    <form onSubmit={(event) => void searchMessages(event)}>
                      <Search size={15} />
                      <input autoFocus value={messageSearchQuery} onChange={(event) => { setMessageSearchQuery(event.target.value); setMessageSearchResults([]); setMessageSearchPerformed(false); }} placeholder="Search messages..." minLength={2} maxLength={100} />
                      <button type="submit" disabled={messageSearchBusy || messageSearchQuery.trim().length < 2}>{messageSearchBusy ? "Searching..." : "Search"}</button>
                    </form>
                    {messageSearchResults.map((result) => <button key={result.id} className="message-search-result" onClick={() => {
                      setMessages((current) => current.some((message) => message.id === result.id)
                        ? current
                        : [...current, result].sort((first, second) => Date.parse(first.createdAt) - Date.parse(second.createdAt)));
                      setMessageSearchOpen(false);
                      window.setTimeout(() => document.getElementById(`message-${result.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 0);
                    }}>
                      <span>{result.content}</span><time>{formatTime(result.createdAt)}</time>
                    </button>)}
                    {!messageSearchBusy && messageSearchPerformed && messageSearchResults.length === 0 && <p className="message-search-empty">No matching messages.</p>}
                  </section>}
                  <div className="conversation-intro"><div className="intro-avatar"><Avatar name={activeName} photoUrl={activeConversation?.members.find((member) => member.userId !== me.id)?.user.profile?.avatarUrl ?? undefined} /></div><p className="eyebrow">{activeRoom ? "PUBLIC SPACE" : "A LITTLE INTRO"}</p><h2>{activeRoom ? `Welcome to ${activeName}` : `Say hello to ${activeName}`}</h2><p>{activeRoom ? "Be kind, be curious, and make room for everyone." : "Your conversation is private and only visible to its members."}</p></div>
                  {messages.map((message, index) => {
                    const own = message.senderId === me.id;
                    const previous = messages[index - 1];
                    const showAuthor = !own && previous?.senderId !== message.senderId;
                    const reactionCounts = (message.reactions ?? []).reduce<Record<string, { count: number; mine: boolean }>>((counts, reaction) => {
                      counts[reaction.emoji] ??= { count: 0, mine: false };
                      counts[reaction.emoji].count += 1;
                      counts[reaction.emoji].mine ||= reaction.userId === me.id;
                      return counts;
                    }, {});
                    const seen = own && activeConversation?.type === "PRIVATE" && otherMember?.lastReadAt
                      ? Date.parse(otherMember.lastReadAt) >= Date.parse(message.createdAt)
                      : false;
                    return (
                      <div key={message.id} id={`message-${message.id}`} className={`message-row ${own ? "message-own" : ""}`}>
                        {!own && <div className="message-avatar-slot">{showAuthor && <Avatar name={message.sender.profile?.fullName ?? message.sender.username} small />}</div>}
                        <div className="message-content">
                          {showAuthor && <span className="message-author">{message.sender.profile?.fullName ?? message.sender.username}</span>}
                          {message.replyTo && <button className="message-reply-preview" onClick={() => document.getElementById(`message-${message.replyTo?.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" })}>
                            <strong>Replying to {message.replyTo.sender.profile?.fullName ?? message.replyTo.sender.username}</strong><span>{message.replyTo.content}</span>
                          </button>}
                          <div className={`message-bubble ${message.voiceMedia ? "voice-message-bubble" : ""}`}>
                            {message.deletedAt
                              ? <em>{message.content}</em>
                              : message.voiceMedia
                              ? <div className="voice-message-player"><audio controls preload="none" src={message.voiceMedia.url} /><span><Mic size={13} /> Voice message</span></div>
                              : <>
                                <span className="message-text-content">{message.content}</span>
                                {(message.attachments ?? []).map((attachment) => attachment.mediaType === "VIDEO"
                                  ? <video key={attachment.id} className="message-media" controls playsInline preload="metadata" poster={attachment.thumbnailUrl ?? undefined} src={attachment.url} />
                                  : <img key={attachment.id} className="message-media" src={attachment.url} alt="Shared photo" loading="lazy" />)}
                              </>}
                          </div>
                          <span className="message-time">{formatTime(message.createdAt)} {message.editedAt && <small>Edited</small>}{own && <Check size={12} />}{seen && <small className="message-seen">Seen</small>}</span>
                          {!message.deletedAt && <div className="message-actions">
                            <button title="Reply" aria-label="Reply to message" onClick={() => { setEditingMessageId(""); setReplyTo(message); }}><Reply size={13} /> Reply</button>
                            {["👍", "❤️", "😂", "😮", "😢", "🙏"].map((emoji) => <button
                              key={emoji}
                              className={reactionCounts[emoji]?.mine ? "message-reaction-active" : ""}
                              title={`React ${emoji}`}
                              aria-label={`React ${emoji}`}
                              onClick={() => void toggleMessageReaction(message, emoji)}
                            >{emoji}{reactionCounts[emoji]?.count ? <small>{reactionCounts[emoji].count}</small> : null}</button>)}
                            {own && !message.voiceMedia && !(message.attachments?.length) && <button title="Edit message" aria-label="Edit message" onClick={() => beginMessageEdit(message)}><Pencil size={13} /> Edit</button>}
                            {own && <button title="Delete message" aria-label="Delete message" onClick={() => void deleteMessage(message)}><Trash2 size={13} /> Delete</button>}
                          </div>}
                        </div>
                      </div>
                    );
                  })}
                  {messages.length === 0 && <div className="empty-message">No messages here yet. Make the first move ✨</div>}
                </div>
                <div className="composer-wrap">
                  {error && <div className="inline-error"><span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss"><X size={14} /></button></div>}
                  {replyTo && <div className="composer-context"><span><strong>Replying to {replyTo.sender.profile?.fullName ?? replyTo.sender.username}</strong><small>{replyTo.content}</small></span><button onClick={() => setReplyTo(null)} aria-label="Cancel reply"><X size={15} /></button></div>}
                  {editingMessageId && <div className="composer-context"><span><strong>Editing message</strong><small>Your change will be visible to conversation members.</small></span><button onClick={() => { setEditingMessageId(""); setMessageText(""); }} aria-label="Cancel edit"><X size={15} /></button></div>}
                  {recordingVoice && <div className="voice-recording-status" role="status"><i /> Recording voice message · {formatDuration(recordingSeconds)} / 1:00</div>}
                  {voiceDraft && <div className="voice-draft"><audio controls preload="metadata" src={voiceDraftUrl} /><span>Preview · {formatDuration(recordingSeconds)}</span><button type="button" className="voice-discard" disabled={voiceBusy} onClick={cancelVoiceDraft} aria-label="Discard voice message"><X size={16} /></button><button type="button" className="voice-send" disabled={voiceBusy || connectionState !== "connected"} onClick={() => void sendVoiceMessage()}>{voiceBusy ? "Sending..." : "Send voice"}</button></div>}
                  <input ref={attachmentInputRef} className="visually-hidden" type="file" accept="image/jpeg,image/png,video/mp4,video/webm" onChange={(event) => { const file = event.target.files?.[0]; if (file) void sendAttachment(file); }} />
                  <div className="composer">
                    {!recordingVoice && !voiceDraft && <>
                      <input value={messageText} onChange={(event) => setMessageText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); sendMessage(); } }} onFocus={() => socket?.emit("typing:start", { conversationId: selectedId })} onBlur={() => socket?.emit("typing:stop", { conversationId: selectedId })} placeholder={`Message ${activeName}...`} maxLength={5000} />
                      {!editingMessageId && <button className="composer-tool" title="Attach photo or video" aria-label="Attach photo or video" disabled={attachmentBusy} onClick={() => attachmentInputRef.current?.click()}><Upload size={16} /></button>}
                      {!editingMessageId && <button className="composer-tool voice-record-btn" title="Record voice message" aria-label="Record voice message" disabled={voiceBusy || attachmentBusy} onClick={() => void startVoiceRecording()}><Mic size={17} /></button>}
                    </>}
                    {recordingVoice && <button className="voice-stop-btn" onClick={stopVoiceRecording}><span /> Stop recording</button>}
                    {!recordingVoice && !voiceDraft && <button className="composer-tool emoji-tool" title="Emoji" onClick={() => setMessageText((value) => `${value} 😊`)}>☺</button>}
                    {!recordingVoice && !voiceDraft && <button className="send-btn" onClick={() => void sendMessage()} disabled={!messageText.trim() || (!editingMessageId && connectionState !== "connected")} aria-label={editingMessageId ? "Save edited message" : "Send message"}>{editingMessageId ? <Check size={17} /> : <Send size={17} />}</button>}
                  </div>
                  <div className="composer-caption"><span><Image size={12} /> Keep it kind. Keep it human.</span><span>{messageText.length}/5000</span></div>
                </div>
              </>
            ) : (
              <div className="welcome-panel"><div className="welcome-art"><div className="art-circle"><MessageCircle size={38} /></div><span className="art-spark spark-one">✦</span><span className="art-spark spark-two">✳</span></div><p className="eyebrow">YOUR NEXT HELLO IS WAITING</p><h2>A little connection<br />goes a long way.</h2><p>Choose a conversation or discover someone new.</p><button className="primary-btn" onClick={() => setShowSearch(true)}>Find someone to chat <ArrowUpRight size={16} /></button></div>
            )}
          </section>
          <aside className="right-panel">
            <div className="right-heading"><span>YOUR COMMUNITY</span></div>
            <div className="community-card"><div className="community-banner"><div className="banner-orb orb-a" /><div className="banner-orb orb-b" /><div className="banner-text"><span>CONNECT TO ANYONE</span><strong>Better, together.</strong></div><span className="banner-symbol">✳</span></div><div className="community-body"><p>Find your people, one conversation at a time.</p><div className="community-stats"><span><strong>{rooms.length}</strong> public rooms</span><span><strong>{conversations.length}</strong> chats</span></div></div></div>
            <div className="section-label right-section-label"><span>QUICK START</span></div>
            <button className="quick-link" onClick={() => setShowSearch(true)}><span className="quick-icon violet"><Users size={17} /></span><span><strong>Meet someone new</strong><small>Search by name or username</small></span><ArrowUpRight size={15} /></button>
            <button className="quick-link" onClick={() => { if (rooms[0]) void joinRoom(rooms[0]); }} disabled={rooms.length === 0}><span className="quick-icon mint"><Hash size={17} /></span><span><strong>Visit a public room</strong><small>Join a community chat</small></span><ArrowUpRight size={15} /></button>
            <div className="guideline-card"><span className="guideline-icon"><Shield size={17} /></span><div><strong>Be kind. Stay safe.</strong><p>Only share what you are comfortable sharing. Blocked users cannot message you.</p></div></div>
            <div className="footer-links"><span>© 2026 CONNECT</span><span>Be kind online</span></div>
          </aside>
        </div>}
      </main>

      {showSearch && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) { setShowSearch(false); setSearchResults([]); } }}>
        <div className="search-modal">
          <div className="modal-title"><div><p className="eyebrow">MAKE A CONNECTION</p><h2>Find your people</h2></div><button className="icon-btn" onClick={() => { setShowSearch(false); setSearchResults([]); }} aria-label="Close"><X size={19} /></button></div>
          <div className="modal-search"><Search size={17} /><input autoFocus value={search} onChange={(event) => void searchUsers(event.target.value)} placeholder="Search name or username..." /></div>
          {searchError && <div className="search-modal-error" role="alert">{searchError}</div>}
          <div className="search-results">
            {profilePreview ? (
              <PublicProfilePreview
                key={profilePreview}
                token={token}
                username={profilePreview}
                onBack={() => setProfilePreview("")}
                onMessage={(user) => void chooseUser(user)}
                onReport={(target) => setReportTarget(target)}
                onFollowChange={(userId, isFollowing) => setSearchResults((current) => current.map((user) => user.id === userId ? { ...user, isFollowing } : user))}
              />
            ) : <>
              {searchResults.map((user) => <div key={user.id} className="search-result">
                <button className="search-result-person" onClick={() => setProfilePreview(user.username)}>
                  <Avatar name={user.profile?.fullName ?? user.username} photoUrl={user.profile?.avatarUrl ?? undefined} />
                  <span><strong>{user.profile?.fullName ?? user.username}</strong><small>@{user.username}{user.profile?.city ? ` · ${user.profile.city}` : ""}</small></span>
                </button>
                <button className="follow-action" disabled={followBusy === user.id} onClick={() => void toggleFollow(user)}>{followBusy === user.id ? "Saving..." : user.isFollowing ? "Following" : "Follow"}</button>
                <button className="result-action" onClick={() => void chooseUser(user)}>Message <ArrowUpRight size={13} /></button>
              </div>)}
              {search.trim().length >= 2 && searchResults.length === 0 && <div className="no-results">No people found. Try another name.</div>}
              {search.trim().length < 2 && <div className="search-hint"><Users size={18} /><span>Search by name, username, city, or state.</span></div>}
            </>}
          </div>
          <div className="modal-footnote"><Shield size={13} /> Only registered users appear in search.</div>
        </div>
      </div>}
      {reportTarget && <ReportDialog token={token} target={reportTarget} onClose={() => setReportTarget(null)} />}
      {callError && !videoCall && !incomingVideoCall && <div className="call-notice" role="alert">
        <span>{callError}</span><button onClick={() => setCallError("")} aria-label="Dismiss call error"><X size={15} /></button>
      </div>}
      {incomingVideoCall && !videoCall && <div className="video-call-backdrop">
        <section className="incoming-call-dialog" role="dialog" aria-modal="true" aria-labelledby="incoming-call-title">
          <div className="incoming-call-icon"><Video size={24} /></div>
          <p className="eyebrow">INCOMING VIDEO CALL</p>
          <h2 id="incoming-call-title">{incomingVideoCall.caller.fullName}</h2>
          <p>@{incomingVideoCall.caller.username} is calling you.</p>
          {callError && <div className="call-error" role="alert">{callError}</div>}
          <div className="incoming-call-actions">
            <button className="call-decline-btn" disabled={callBusy} onClick={() => void rejectVideoCall()}><PhoneOff size={17} />{callBusy ? " Please wait" : " Decline"}</button>
            <button className="call-answer-btn" disabled={callBusy} onClick={() => void answerVideoCall()}><Phone size={17} />{callBusy ? " Connecting..." : " Answer"}</button>
          </div>
        </section>
      </div>}
      {videoCall && <div className="video-call-backdrop">
        <section className="video-call-window" role="dialog" aria-modal="true" aria-label={`Video call with ${videoCall.otherName}`}>
          <header className="video-call-header">
            <div><strong>{videoCall.otherName}</strong><span>{videoCall.status === "ringing" ? "Calling..." : videoCall.status === "connected" ? "Connected" : "Connecting..."}</span></div>
              <button className="video-call-close" onClick={() => void endVideoCall()} aria-label="End call"><PhoneOff size={17} /></button>
          </header>
          <div className="video-call-stage">
            <video ref={remoteVideoRef} className="remote-video" autoPlay playsInline />
            {videoCall.status !== "connected" && <div className="video-call-placeholder"><div className="incoming-call-icon"><Video size={22} /></div><strong>{videoCall.status === "ringing" ? "Waiting for answer" : "Connecting securely"}</strong><span>Your call is private and only available to this conversation.</span></div>}
            <div className="local-video-wrap"><video ref={localVideoRef} className="local-video" autoPlay muted playsInline /><span>You</span></div>
          </div>
          <footer className="video-call-controls">
            <button className={microphoneMuted ? "call-control is-disabled" : "call-control"} onClick={() => {
              const muted = !microphoneMuted;
              localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = !muted; });
              setMicrophoneMuted(muted);
            }} aria-label={microphoneMuted ? "Turn microphone on" : "Mute microphone"}>{microphoneMuted ? <MicOff size={18} /> : <Mic size={18} />}</button>
            <button className={cameraDisabled ? "call-control is-disabled" : "call-control"} onClick={() => {
              const disabled = !cameraDisabled;
              localStreamRef.current?.getVideoTracks().forEach((track) => { track.enabled = !disabled; });
              setCameraDisabled(disabled);
            }} aria-label={cameraDisabled ? "Turn camera on" : "Turn camera off"}>{cameraDisabled ? <CameraOff size={18} /> : <Camera size={18} />}</button>
            <button className="call-end-control" onClick={() => void endVideoCall()} aria-label="End video call"><PhoneOff size={18} /></button>
          </footer>
          {callError && <div className="call-error" role="alert">{callError}</div>}
        </section>
      </div>}
    </div>
  );
}

function Avatar({ name, small = false, online = false, photoUrl }: { name: string; small?: boolean; online?: boolean; photoUrl?: string }) {
  const [failedPhotoUrl, setFailedPhotoUrl] = useState("");
  const variants = ["avatar-lilac", "avatar-peach", "avatar-sky", "avatar-green", "avatar-rose"];
  const index = [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % variants.length;
  return <span className={`avatar ${variants[index]} ${small ? "avatar-small" : ""}`} aria-label={name}>{photoUrl && failedPhotoUrl !== photoUrl ? <img src={photoUrl} alt="" onError={() => setFailedPhotoUrl(photoUrl)} /> : initials(name)}{online && <i className="avatar-online" />}</span>;
}

type RandomMatchView = {
  id: string;
  conversationId: string;
  otherUser: { id: string; username: string; profile?: { fullName: string | null } | null };
};

function RandomConnectPanel({ token, socket, onOpenConversation }: {
  token: string;
  socket: Socket | null;
  onOpenConversation: (conversationId: string) => void;
}) {
  const [match, setMatch] = useState<RandomMatchView | null>(null);
  const [preference, setPreference] = useState<"ANYWHERE" | "SAME_STATE">("ANYWHERE");
  const [preferenceBusy, setPreferenceBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    api<{ match: RandomMatchView | null; waiting: boolean; preference: "ANYWHERE" | "SAME_STATE" }>("/random/current", token)
      .then((result) => {
        if (!active) return;
        setMatch(result.match);
        setWaiting(result.waiting);
        setPreference(result.preference);
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : "Could not restore your random connection.");
      });
    return () => { active = false; };
  }, [token]);

  useEffect(() => {
    if (!socket) return;
    const onMatched = (nextMatch: RandomMatchView) => {
      setMatch(nextMatch);
      setWaiting(false);
      setError("");
      setNotice("");
    };
    const onEnded = (event: { id: string; endedBy?: string; reason?: string }) => {
      setMatch((current) => current?.id === event.id ? null : current);
      setWaiting(false);
      if (event.reason === "blocked") setNotice("This connection ended because a participant blocked the other.");
      else if (event.endedBy) setNotice("This connection has ended.");
    };
    socket.on("random:matched", onMatched);
    socket.on("random:ended", onEnded);
    return () => {
      socket.off("random:matched", onMatched);
      socket.off("random:ended", onEnded);
    };
  }, [socket]);

  useEffect(() => {
    if (!waiting) return;
    const heartbeat = window.setInterval(() => {
      void api<{ waiting: boolean }>("/random/heartbeat", token, { method: "POST" })
        .then((result) => {
          if (!result.waiting && !match) {
            setWaiting(false);
            setNotice("Your search expired. Find someone again to continue.");
          }
        })
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : "Could not keep your matching queue active.");
        });
    }, 60_000);
    return () => window.clearInterval(heartbeat);
  }, [waiting, token, match]);

  const findNext = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (match) {
        await api(`/random/${encodeURIComponent(match.id)}/skip`, token, { method: "POST" });
        setMatch(null);
      }
      const result = await api<{ status: "WAITING" | "MATCHED"; match?: RandomMatchView }>("/random/connect", token, {
        method: "POST",
        body: JSON.stringify({ preference }),
      });
      setMatch(result.match ?? null);
      setWaiting(result.status === "WAITING");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not find a connection.");
    } finally {
      setBusy(false);
    }
  };

  const stopSearching = async () => {
    setBusy(true);
    setError("");
    try {
      await api("/random/queue", token, { method: "DELETE" });
      setWaiting(false);
      setNotice("You left the matching queue.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not leave the matching queue.");
    } finally {
      setBusy(false);
    }
  };

  const endConnection = async () => {
    if (!match) return;
    setBusy(true);
    setError("");
    try {
      await api(`/random/${encodeURIComponent(match.id)}/end`, token, { method: "POST" });
      setMatch(null);
      setNotice("Connection ended.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not end this connection.");
    } finally {
      setBusy(false);
    }
  };

  const blockPerson = async () => {
    if (!match || !window.confirm(`Block @${match.otherUser.username}? They will no longer be able to contact you.`)) return;
    setBusy(true);
    setError("");
    try {
      await api(`/users/${encodeURIComponent(match.otherUser.id)}/block`, token, { method: "POST" });
      setMatch(null);
      setNotice(`@${match.otherUser.username} was blocked.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not block this user.");
    } finally {
      setBusy(false);
    }
  };

  const savePreference = async (nextPreference: "ANYWHERE" | "SAME_STATE") => {
    const previousPreference = preference;
    setPreference(nextPreference);
    setPreferenceBusy(true);
    setError("");
    try {
      const result = await api<{ preference: "ANYWHERE" | "SAME_STATE" }>("/random/preferences", token, {
        method: "PUT",
        body: JSON.stringify({ preference: nextPreference }),
      });
      setPreference(result.preference);
    } catch (cause) {
      setPreference(previousPreference);
      setError(cause instanceof Error ? cause.message : "Could not save your matching preference.");
    } finally {
      setPreferenceBusy(false);
    }
  };

  const otherName = match?.otherUser.profile?.fullName || match?.otherUser.username;
  return (
    <section className="random-page">
      <div className="random-heading"><div><p className="eyebrow">MEET SOMEONE NEW</p><h1>Random connect</h1><p>Meet an opted-in member and start a private conversation.</p></div><span className="random-shield"><Shield size={16} /> Your safety comes first</span></div>
      {error && <div className="feed-error" role="alert">{error}</div>}
      {notice && <div className="feed-status" role="status">{notice}</div>}
      <div className="random-card">
        <div className="random-art"><span className="random-art-orbit orbit-left" /><span className="random-art-orbit orbit-right" /><span className="random-art-icon"><Shuffle size={34} /></span><span className="random-art-star star-left">✦</span><span className="random-art-star star-right">✳</span></div>
        {match ? <>
          <p className="eyebrow">YOU'RE CONNECTED</p>
          <div className="random-person"><Avatar name={otherName ?? "New connection"} /><div><strong>{otherName}</strong><span>@{match.otherUser.username}</span></div></div>
          <p className="random-description">A private conversation is ready. Say hello whenever you're ready.</p>
          <div className="random-actions">
            <button className="primary-btn" onClick={() => onOpenConversation(match.conversationId)}><MessageCircle size={16} /> Open chat</button>
            <button className="random-secondary" disabled={busy} onClick={() => void findNext()}><Shuffle size={15} />{busy ? "Finding..." : "Next person"}</button>
          </div>
          <div className="random-safety-actions"><button disabled={busy} onClick={() => void endConnection()}>End connection</button><button disabled={busy} onClick={() => void blockPerson()}>Block user</button></div>
        </> : waiting ? <>
          <p className="eyebrow">LOOKING FOR SOMEONE</p>
          <h2>Finding your next hello</h2>
          <p className="random-description">We’ll connect you when a compatible opted-in member is available.</p>
          <button className="random-secondary" disabled={busy} onClick={() => void stopSearching()}><X size={15} /> Stop searching</button>
        </> : <>
          <p className="eyebrow">A FRESH CONVERSATION</p>
          <h2>Who will you meet today?</h2>
          <p className="random-description">Only members who are available for random discovery can be matched.</p>
          <label className="random-preference">Matching preference
            <select value={preference} disabled={busy || preferenceBusy} onChange={(event) => void savePreference(event.target.value === "SAME_STATE" ? "SAME_STATE" : "ANYWHERE")}>
              <option value="ANYWHERE">Anywhere in India</option>
              <option value="SAME_STATE">Same state</option>
            </select>
          </label>
          <button className="primary-btn" disabled={busy || preferenceBusy} onClick={() => void findNext()}><Shuffle size={16} />{busy ? "Connecting..." : "Find someone"}</button>
        </>}
        <div className="random-footnote"><Shield size={14} /><span>Connections create a private chat. You can leave or block someone at any time.</span></div>
      </div>
    </section>
  );
}

function ProfilePanel({ token, user, onSaved }: { token: string; user: User; onSaved: (user: User) => void }) {
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [fields, setFields] = useState({
    username: user.username,
    fullName: user.profile?.fullName ?? "",
    bio: user.profile?.bio ?? "",
    city: user.profile?.city ?? "",
    state: user.profile?.state ?? "",
    isPrivate: user.profile?.isPrivate ?? false,
  });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    api<{ user: ProfileData }>("/profile", token).then(({ user: result }) => {
      if (!active) return;
      setProfile(result);
      setFields({
        username: result.username,
        fullName: result.profile?.fullName ?? "",
        bio: result.profile?.bio ?? "",
        city: result.profile?.city ?? "",
        state: result.profile?.state ?? "",
        isPrivate: result.profile?.isPrivate ?? false,
      });
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Could not load your profile.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token]);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const result = await api<{ user: ProfileData }>("/profile", token, {
        method: "PATCH",
        body: JSON.stringify(fields),
      });
      setProfile(result.user);
      onSaved(result.user);
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save your profile.");
    } finally {
      setBusy(false);
    }
  };

  const uploadPhoto = async (event: ChangeEvent<HTMLInputElement>) => {
    const photo = event.target.files?.[0];
    event.target.value = "";
    if (!photo) return;
    if (!["image/jpeg", "image/png"].includes(photo.type) || photo.size > 10 * 1024 * 1024) {
      setPhotoError("Choose a JPEG or PNG image up to 10 MB.");
      return;
    }
    setPhotoBusy(true);
    setPhotoError("");
    const data = new FormData();
    data.append("file", photo);
    try {
      const result = await api<{ avatarUrl: string }>("/profile/avatar", token, { method: "POST", body: data });
      setProfile((current) => current ? {
        ...current,
        profile: current.profile ? { ...current.profile, avatarUrl: result.avatarUrl } : {
          fullName: fields.fullName,
          bio: "",
          city: null,
          state: null,
          avatarUrl: result.avatarUrl,
          isPrivate: false,
        },
      } : current);
      onSaved({
        ...user,
        profile: user.profile ? { ...user.profile, avatarUrl: result.avatarUrl } : {
          fullName: fields.fullName,
          bio: fields.bio,
          city: fields.city || null,
          state: fields.state || null,
          avatarUrl: result.avatarUrl,
          isPrivate: fields.isPrivate,
        },
      });
    } catch (cause) {
      setPhotoError(cause instanceof Error ? cause.message : "Could not update your profile photo.");
    } finally {
      setPhotoBusy(false);
    }
  };

  const removePhoto = async () => {
    setPhotoBusy(true);
    setPhotoError("");
    try {
      await api("/profile/avatar", token, { method: "DELETE" });
      setProfile((current) => current?.profile ? { ...current, profile: { ...current.profile, avatarUrl: null } } : current);
      onSaved(user.profile ? { ...user, profile: { ...user.profile, avatarUrl: null } } : user);
    } catch (cause) {
      setPhotoError(cause instanceof Error ? cause.message : "Could not remove your profile photo.");
    } finally {
      setPhotoBusy(false);
    }
  };

  return (
    <section className="profile-page">
      <div className="profile-title"><div><p className="eyebrow">YOUR ACCOUNT</p><h1>My profile</h1><p>Choose what people can see when they find you.</p></div><span className={`profile-presence ${profile?.isOnline ? "online" : ""}`}><i />{profile?.isOnline ? "Online" : "Offline"}</span></div>
      {error && <div className="profile-error" role="alert">{error}</div>}
      {loading ? <div className="profile-loading">Loading your profile...</div> : (
        <div className="profile-layout">
          <aside className="profile-summary">
            <Avatar name={fields.fullName || fields.username} photoUrl={profile?.profile?.avatarUrl ?? undefined} />
            <strong>{fields.fullName || fields.username}</strong>
            <span>@{fields.username}</span>
            <div className="profile-counts">
              <span><strong>{profile?._count.followers ?? 0}</strong> followers</span>
              <span><strong>{profile?._count.following ?? 0}</strong> following</span>
            </div>
            <label className="profile-photo-button"><Upload size={14} />{photoBusy ? "Saving photo..." : profile?.profile?.avatarUrl ? "Change photo" : "Add profile photo"}<input ref={photoInput} type="file" accept="image/jpeg,image/png" disabled={photoBusy} onChange={(event) => void uploadPhoto(event)} /></label>
            {profile?.profile?.avatarUrl && <button className="profile-photo-remove" disabled={photoBusy} onClick={() => void removePhoto()}>Remove photo</button>}
            {photoError && <p className="profile-photo-error" role="alert">{photoError}</p>}
            <div className="profile-photo-note"><Image size={15} /><span>JPEG or PNG, up to 10 MB. Photos are stored privately and served with short-lived access links.</span></div>
          </aside>
          <form className="profile-form" onSubmit={(event) => void save(event)}>
            <div className="profile-form-heading"><div><h2>Profile details</h2><p>Your username is visible to other members.</p></div>{profile?.profile?.isPrivate && <span className="privacy-badge"><LockKeyhole size={13} /> Private</span>}</div>
            <label htmlFor="profile-username">Username</label>
            <input id="profile-username" value={fields.username} onChange={(event) => { setFields((value) => ({ ...value, username: event.target.value })); setSaved(false); }} minLength={3} maxLength={24} pattern="[A-Za-z0-9_]+" required />
            <label htmlFor="profile-name">Full name</label>
            <input id="profile-name" value={fields.fullName} onChange={(event) => { setFields((value) => ({ ...value, fullName: event.target.value })); setSaved(false); }} maxLength={80} required />
            <label htmlFor="profile-bio">Bio</label>
            <textarea id="profile-bio" value={fields.bio} onChange={(event) => { setFields((value) => ({ ...value, bio: event.target.value })); setSaved(false); }} maxLength={300} rows={4} placeholder="A little about you..." />
            <div className="profile-location-fields">
              <div><label htmlFor="profile-city">City</label><input id="profile-city" value={fields.city} onChange={(event) => { setFields((value) => ({ ...value, city: event.target.value })); setSaved(false); }} maxLength={80} placeholder="e.g. Pune" /></div>
              <div><label htmlFor="profile-state">State</label><input id="profile-state" value={fields.state} onChange={(event) => { setFields((value) => ({ ...value, state: event.target.value })); setSaved(false); }} maxLength={80} placeholder="e.g. Maharashtra" /></div>
            </div>
            <label className="privacy-control"><input type="checkbox" checked={fields.isPrivate} onChange={(event) => { setFields((value) => ({ ...value, isPrivate: event.target.checked })); setSaved(false); }} /><span><strong>Private profile</strong><small>Hide your bio and location from other users. New follows and conversations are disabled.</small></span></label>
            {saved && <div className="profile-saved" role="status">Your profile was saved.</div>}
            <button className="profile-save" disabled={busy}>{busy ? "Saving..." : "Save changes"}</button>
          </form>
        </div>
      )}
    </section>
  );
}

function FeedPanel({ token, user, sharedPostId, onDiscover, onReport }: {
  token: string;
  user: User;
  sharedPostId: string;
  onDiscover: () => void;
  onReport: (target: ReportTarget) => void;
}) {
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [caption, setCaption] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [comments, setComments] = useState<Record<string, PostComment[]>>({});
  const [commentText, setCommentText] = useState<Record<string, string>>({});
  const [expandedComments, setExpandedComments] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [busyPost, setBusyPost] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      if (sharedPostId) {
        const result = await api<{ post: FeedPost }>(`/posts/${encodeURIComponent(sharedPostId)}`, token);
        setPosts([result.post]);
      } else {
        const result = await api<{ posts: FeedPost[] }>("/feed", token);
        setPosts(result.posts);
      }
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load the feed.");
    }
  }, [sharedPostId, token]);

  useEffect(() => { void refresh(); }, [refresh]);

  const uploadPost = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!file) {
      setError("Choose a JPEG, PNG, MP4, or WebM file first.");
      return;
    }
    const maximumBytes = file.type.startsWith("image/") ? 10 * 1024 * 1024 : 100 * 1024 * 1024;
    if (file.size > maximumBytes) {
      setError(file.type.startsWith("image/") ? "Images must be 10 MB or smaller." : "Videos must be 100 MB or smaller.");
      return;
    }
    setUploading(true);
    setError("");
    setStatus("");
    const data = new FormData();
    data.append("file", file);
    data.append("caption", caption);
    try {
      const result = await api<{ post: FeedPost }>("/posts", token, { method: "POST", body: data });
      setPosts((current) => [result.post, ...current.filter((post) => post.id !== result.post.id)]);
      setCaption("");
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
      setStatus("Your post was shared.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not upload this post.");
    } finally {
      setUploading(false);
    }
  };

  const toggleLike = async (post: FeedPost) => {
    if (busyPost) return;
    setBusyPost(post.id);
    setError("");
    try {
      const result = await api<{ isLiked: boolean; likes: number }>(`/posts/${encodeURIComponent(post.id)}/like`, token, {
        method: post.isLiked ? "DELETE" : "POST",
      });
      setPosts((current) => current.map((item) => item.id === post.id
        ? { ...item, isLiked: result.isLiked, _count: { ...item._count, likes: result.likes } }
        : item));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update this like.");
    } finally {
      setBusyPost("");
    }
  };

  const toggleComments = async (postId: string) => {
    if (expandedComments.includes(postId)) {
      setExpandedComments((current) => current.filter((id) => id !== postId));
      return;
    }
    setExpandedComments((current) => [...current, postId]);
    if (comments[postId]) return;
    try {
      const result = await api<{ comments: PostComment[] }>(`/posts/${encodeURIComponent(postId)}/comments`, token);
      setComments((current) => ({ ...current, [postId]: result.comments }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load comments.");
    }
  };

  const addComment = async (event: FormEvent<HTMLFormElement>, postId: string) => {
    event.preventDefault();
    const content = commentText[postId]?.trim() ?? "";
    if (!content || busyPost) return;
    setBusyPost(postId);
    setError("");
    try {
      const result = await api<{ comment: PostComment }>(`/posts/${encodeURIComponent(postId)}/comments`, token, {
        method: "POST",
        body: JSON.stringify({ content }),
      });
      setComments((current) => ({ ...current, [postId]: [...(current[postId] ?? []), result.comment] }));
      setCommentText((current) => ({ ...current, [postId]: "" }));
      setPosts((current) => current.map((post) => post.id === postId
        ? { ...post, _count: { ...post._count, comments: post._count.comments + 1 } }
        : post));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add your comment.");
    } finally {
      setBusyPost("");
    }
  };

  const sharePost = async (post: FeedPost) => {
    setBusyPost(post.id);
    setError("");
    setStatus("");
    try {
      const result = await api<{ shareCount: number; url: string }>(`/posts/${encodeURIComponent(post.id)}/share`, token, { method: "POST" });
      setPosts((current) => current.map((item) => item.id === post.id ? { ...item, shareCount: result.shareCount } : item));
      if (navigator.share) {
        try {
          await navigator.share({ title: "Connect to Anyone", text: post.caption, url: result.url });
          setStatus("Post shared.");
        } catch (cause) {
          if (!(cause instanceof DOMException && cause.name === "AbortError")) throw cause;
        }
      } else {
        await navigator.clipboard.writeText(result.url);
        setStatus("Post link copied to clipboard.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not share this post.");
    } finally {
      setBusyPost("");
    }
  };

  const deletePost = async (post: FeedPost) => {
    if (post.userId !== user.id || !window.confirm("Delete this post and its uploaded media?")) return;
    setBusyPost(post.id);
    setError("");
    try {
      await api(`/posts/${encodeURIComponent(post.id)}`, token, { method: "DELETE" });
      setPosts((current) => current.filter((item) => item.id !== post.id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete this post.");
    } finally {
      setBusyPost("");
    }
  };

  return (
    <section className="feed-page">
      <div className="feed-heading"><div><p className="eyebrow">YOUR COMMUNITY</p><h1>Photo & video feed</h1><p>Posts from people you follow and your own profile.</p></div><button className="owner-refresh" onClick={() => void refresh()}>Refresh</button></div>
      {error && <div className="feed-error" role="alert">{error}</div>}
      {status && <div className="feed-status" role="status">{status}</div>}
      {!sharedPostId && <form className="post-upload-form" onSubmit={(event) => void uploadPost(event)}>
        <div className="post-upload-title"><Avatar name={user.profile?.fullName ?? user.username} photoUrl={user.profile?.avatarUrl ?? undefined} /><div><strong>Share a moment</strong><small>JPEG, PNG, MP4, or WebM</small></div></div>
        <textarea value={caption} onChange={(event) => setCaption(event.target.value)} maxLength={2200} rows={3} placeholder="Write a caption..." />
        <div className="post-upload-actions"><label className="post-file-label"><Upload size={15} />{file ? file.name : "Choose media"}<input ref={fileInput} type="file" accept="image/jpeg,image/png,video/mp4,video/webm" onChange={(event) => { setFile(event.target.files?.[0] ?? null); setError(""); }} /></label><span>{caption.length}/2200</span><button className="post-submit" disabled={uploading || !file}>{uploading ? "Uploading..." : "Share post"}</button></div>
      </form>}
      {posts.map((post) => <article className="feed-post" key={post.id}>
        <header className="feed-post-header"><Avatar name={post.user.profile?.fullName ?? post.user.username} photoUrl={post.user.profile?.avatarUrl ?? undefined} /><div><strong>{post.user.profile?.fullName ?? post.user.username}</strong><small>@{post.user.username} · {new Date(post.createdAt).toLocaleString()}</small></div>{post.userId === user.id
          ? <button className="post-delete" title="Delete post" disabled={busyPost === post.id} onClick={() => void deletePost(post)}><Trash2 size={15} /></button>
          : <button className="post-report" title="Report post" aria-label="Report post" onClick={() => onReport({ targetType: "POST", targetId: post.id, label: `post by @${post.user.username}` })}><Flag size={15} /></button>}</header>
        {post.media.mediaType === "VIDEO"
          ? <video className="feed-media" controls playsInline preload="metadata" poster={post.media.thumbnailUrl ?? undefined}><source src={post.media.publicUrl} type={post.media.contentType} /></video>
          : <img className="feed-media" src={post.media.publicUrl} alt={post.caption || "Shared photo"} loading="lazy" />}
        {post.caption && <p className="feed-caption">{post.caption}</p>}
        <div className="feed-post-actions">
          <button className={post.isLiked ? "liked" : ""} disabled={busyPost === post.id} onClick={() => void toggleLike(post)}><Heart size={16} fill={post.isLiked ? "currentColor" : "none"} />{post._count.likes}</button>
          <button onClick={() => void toggleComments(post.id)}><MessageSquare size={16} />{post._count.comments}</button>
          <button disabled={busyPost === post.id} onClick={() => void sharePost(post)}><Share2 size={16} />{post.shareCount}</button>
        </div>
        {expandedComments.includes(post.id) && <div className="post-comments">
          {(comments[post.id] ?? []).map((comment) => <div className="post-comment" key={comment.id}><strong>{comment.user.profile?.fullName ?? comment.user.username}</strong><span>{comment.content}</span></div>)}
          <form onSubmit={(event) => void addComment(event, post.id)}><input value={commentText[post.id] ?? ""} onChange={(event) => setCommentText((current) => ({ ...current, [post.id]: event.target.value }))} maxLength={1000} placeholder="Write a comment..." /><button disabled={busyPost === post.id || !commentText[post.id]?.trim()} aria-label="Send comment"><Send size={15} /></button></form>
        </div>}
      </article>)}
      {posts.length === 0 && !error && <div className="feed-empty"><div className="empty-icon"><Image size={20} /></div><strong>Your feed is waiting for its first post</strong><p>Follow people or share a photo or video to get started.</p><button className="primary-btn" onClick={onDiscover}>Discover people <ArrowUpRight size={15} /></button></div>}
    </section>
  );
}

function PublicProfilePreview({ token, username, onBack, onMessage, onReport, onFollowChange }: {
  token: string;
  username: string;
  onBack: () => void;
  onMessage: (user: SearchUser) => void;
  onReport: (target: ReportTarget) => void;
  onFollowChange: (userId: string, isFollowing: boolean) => void;
}) {
  const [user, setUser] = useState<PublicProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    api<{ user: PublicProfileData }>(`/users/${encodeURIComponent(username)}`, token).then(({ user: result }) => {
      if (active) setUser(result);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : "Could not load this profile.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token, username]);

  const toggleFollow = async () => {
    if (!user || busy) return;
    setBusy(true);
    setError("");
    const isFollowing = !user.isFollowing;
    try {
      await api(`/users/${encodeURIComponent(user.id)}/follow`, token, {
        method: isFollowing ? "POST" : "DELETE",
      });
      setUser({ ...user, isFollowing });
      onFollowChange(user.id, isFollowing);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update follow status.");
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="profile-preview-loading">Loading profile...</div>;
  if (error && !user) return <div className="profile-preview-error"><button onClick={onBack}>Back to results</button><p>{error}</p></div>;
  if (!user) return null;

  return (
    <div className="profile-preview">
      <button className="profile-preview-back" onClick={onBack}>← Back to results</button>
      <div className="profile-preview-heading"><Avatar name={user.profile?.fullName ?? user.username} online={user.isOnline} photoUrl={user.profile?.avatarUrl ?? undefined} /><div><strong>{user.profile?.fullName ?? user.username}</strong><span>@{user.username} · {user.isOnline ? "Online" : "Offline"}</span></div></div>
      {user.isPrivate ? <div className="private-profile-note"><LockKeyhole size={16} /><span>This profile is private. Profile details and new conversations are unavailable.</span></div> : <>
        <p className="profile-preview-bio">{user.profile?.bio || "This member hasn't added a bio yet."}</p>
        {(user.profile?.city || user.profile?.state) && <p className="profile-preview-location"><MapPin size={14} />{[user.profile.city, user.profile.state].filter(Boolean).join(", ")}</p>}
        <div className="profile-preview-counts"><span><strong>{user.followerCount ?? 0}</strong> followers</span><span><strong>{user.followingCount ?? 0}</strong> following</span></div>
      </>}
      {error && <div className="profile-preview-error" role="alert">{error}</div>}
      <div className="profile-preview-actions">
        <button className="profile-report-btn" onClick={() => onReport({ targetType: "USER", targetId: user.id, label: `@${user.username}` })}><Flag size={13} />Report</button>
        {!user.isPrivate && <button className="profile-follow-btn" disabled={busy} onClick={() => void toggleFollow()}>{busy ? "Saving..." : user.isFollowing ? "Following" : "Follow"}</button>}
        {!user.isPrivate && <button className="profile-message-btn" onClick={() => onMessage({
          id: user.id,
          username: user.username,
          profile: user.profile,
          isFollowing: user.isFollowing,
        })}>Message <ArrowUpRight size={14} /></button>}
      </div>
    </div>
  );
}

function ReportDialog({ token, target, onClose }: {
  token: string;
  target: ReportTarget;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("SPAM");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/reports", token, {
        method: "POST",
        body: JSON.stringify({
          targetType: target.targetType,
          targetId: target.targetId,
          reason,
          ...(details.trim() ? { details: details.trim() } : {}),
        }),
      });
      setSubmitted(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not submit your report.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop report-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
      <section className="report-dialog" role="dialog" aria-modal="true" aria-labelledby="report-dialog-title">
        <div className="modal-title"><div><p className="eyebrow">KEEP THE COMMUNITY SAFE</p><h2 id="report-dialog-title">{submitted ? "Report received" : "Report this content"}</h2></div><button className="icon-btn" disabled={busy} onClick={onClose} aria-label="Close"><X size={19} /></button></div>
        {submitted ? <div className="report-success"><Shield size={22} /><p>Thank you. Your report about {target.label} was sent to the Super Owner review queue.</p><button className="primary-btn" onClick={onClose}>Done</button></div> : <form onSubmit={(event) => void submit(event)}>
          <p className="report-target-label">Reporting {target.label}</p>
          <label htmlFor="report-reason">Reason</label>
          <select id="report-reason" value={reason} onChange={(event) => setReason(event.target.value)}>
            <option value="SPAM">Spam or misleading content</option>
            <option value="HARASSMENT">Harassment or bullying</option>
            <option value="HATE_SPEECH">Hate speech</option>
            <option value="SEXUAL_CONTENT">Sexual or non-consensual content</option>
            <option value="VIOLENCE">Violence or threats</option>
            <option value="SCAM">Scam or fraud</option>
            <option value="OTHER">Something else</option>
          </select>
          <label htmlFor="report-details">Additional details <span>Optional</span></label>
          <textarea id="report-details" value={details} onChange={(event) => setDetails(event.target.value)} maxLength={1000} rows={4} placeholder="Share context that can help review this report..." />
          {error && <div className="owner-error" role="alert">{error}</div>}
          <div className="report-dialog-actions"><button type="button" className="random-secondary" disabled={busy} onClick={onClose}>Cancel</button><button type="submit" className="primary-btn" disabled={busy}>{busy ? "Sending..." : "Submit report"}</button></div>
        </form>}
      </section>
    </div>
  );
}

function OwnerDashboard({ token }: { token: string }) {
  const [overview, setOverview] = useState<OwnerOverview | null>(null);
  const [users, setUsers] = useState<OwnerUser[]>([]);
  const [reports, setReports] = useState<OwnerReport[]>([]);
  const [announcement, setAnnouncement] = useState("");
  const [announcementStatus, setAnnouncementStatus] = useState("");
  const [announcementBusy, setAnnouncementBusy] = useState(false);
  const [reportFilter, setReportFilter] = useState<"OPEN" | "RESOLVED" | "DISMISSED" | "ALL">("OPEN");
  const [error, setError] = useState("");
  const [busyUser, setBusyUser] = useState("");
  const [busyReport, setBusyReport] = useState("");
  const refresh = useCallback(async () => {
    try {
      const [summary, userList, reportList] = await Promise.all([
        api<OwnerOverview>("/owner/overview", token),
        api<{ users: OwnerUser[] }>("/owner/users", token),
        api<{ reports: OwnerReport[] }>(`/owner/reports?status=${reportFilter}`, token),
      ]);
      setOverview(summary);
      setUsers(userList.users);
      setReports(reportList.reports);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load owner dashboard.");
    }
  }, [reportFilter, token]);
  useEffect(() => { void refresh(); }, [refresh]);

  const setSuspended = async (user: OwnerUser, suspended: boolean) => {
    setBusyUser(user.id);
    try {
      await api(`/owner/users/${encodeURIComponent(user.id)}/suspension`, token, {
        method: "PATCH",
        body: JSON.stringify({ suspended }),
      });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update account.");
    } finally {
      setBusyUser("");
    }
  };

  const setReportStatus = async (report: OwnerReport, status: "RESOLVED" | "DISMISSED") => {
    setBusyReport(report.id);
    setError("");
    try {
      await api(`/owner/reports/${encodeURIComponent(report.id)}`, token, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update this report.");
    } finally {
      setBusyReport("");
    }
  };

  const deleteReportedPost = async (report: OwnerReport) => {
    if (!report.post || report.status !== "OPEN" || !window.confirm("Remove this reported post and its uploaded media?")) return;
    setBusyReport(report.id);
    setError("");
    try {
      await api(`/owner/posts/${encodeURIComponent(report.targetId)}`, token, { method: "DELETE" });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove this post. Confirm media storage is configured.");
    } finally {
      setBusyReport("");
    }
  };

  const suspendReportedUser = async (report: OwnerReport) => {
    const target = report.reportedUser;
    if (!target || target.role === "OWNER" || target.disabledAt || report.status !== "OPEN") return;
    if (!window.confirm(`Suspend @${target.username}? This revokes active sessions.`)) return;
    setBusyReport(report.id);
    setError("");
    try {
      await api(`/owner/users/${encodeURIComponent(target.id)}/suspension`, token, {
        method: "PATCH",
        body: JSON.stringify({ suspended: true }),
      });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not suspend this account.");
    } finally {
      setBusyReport("");
    }
  };

  const sendAnnouncement = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAnnouncementBusy(true);
    setAnnouncementStatus("");
    setError("");
    try {
      const result = await api<{ recipients: number }>("/owner/announcements", token, {
        method: "POST",
        body: JSON.stringify({ message: announcement }),
      });
      setAnnouncement("");
      setAnnouncementStatus(`Announcement delivered to ${result.recipients} active accounts.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not publish announcement.");
    } finally {
      setAnnouncementBusy(false);
    }
  };

  const metrics = overview ? [
    ["Registered users", overview.users.toLocaleString()],
    ["Active accounts", overview.activeUsers.toLocaleString()],
    ["Online now", overview.onlineUsers.toLocaleString()],
    ["Messages", overview.messages.toLocaleString()],
    ["Public rooms", overview.publicRooms.toLocaleString()],
    ["Private chats", overview.privateConversations.toLocaleString()],
    ["Open reports", overview.openReports.toLocaleString()],
  ] : [];
  return (
    <section className="owner-dashboard">
      <div className="owner-title-row"><div><p className="eyebrow">SUPER OWNER</p><h1>Platform overview</h1><p>Account controls and live totals from the platform database.</p></div><button className="owner-refresh" onClick={() => void refresh()}>Refresh</button></div>
      {error && <div className="owner-error">{error}</div>}
      <div className="owner-metrics">{metrics.map(([label, value]) => <article key={label} className="owner-metric"><span>{label}</span><strong>{value}</strong></article>)}</div>
      {!overview && !error && <div className="owner-loading">Loading platform data...</div>}
      <section className="owner-announcement">
        <div><h2>Platform announcement</h2><p>Send a persistent notification to all active accounts. This action is recorded in the audit log.</p></div>
        <form onSubmit={(event) => void sendAnnouncement(event)}>
          <textarea value={announcement} onChange={(event) => setAnnouncement(event.target.value)} maxLength={280} required placeholder="Write an important platform update..." aria-label="Announcement message" />
          <div><small>{announcement.length}/280</small><button className="primary-btn" type="submit" disabled={announcementBusy || !announcement.trim()}>{announcementBusy ? "Sending..." : "Send announcement"}</button></div>
        </form>
        {announcementStatus && <p className="owner-announcement-status" role="status">{announcementStatus}</p>}
      </section>
      <div className="owner-users">
        <div className="owner-table-heading"><div><h2>Accounts</h2><p>Showing the 50 most recently registered accounts.</p></div></div>
        <div className="owner-table-wrap"><table><thead><tr><th>PERSON</th><th>USERNAME</th><th>STATUS</th><th>JOINED</th><th>ACTION</th></tr></thead><tbody>
          {users.map((user) => {
            const suspended = Boolean(user.disabledAt);
            return <tr key={user.id}>
              <td><strong>{user.profile?.fullName ?? user.username}</strong><small>{user.email ?? "Mobile-only account"}</small></td>
              <td>@{user.username}{user.role === "OWNER" && <span className="owner-tag">OWNER</span>}</td>
              <td><span className={`account-status ${suspended ? "suspended" : "active"}`}>{suspended ? "Suspended" : "Active"}</span></td>
              <td>{new Date(user.createdAt).toLocaleDateString()}</td>
              <td>{user.role === "OWNER" ? <span className="protected-label">Protected</span> : <button className={`suspension-action ${suspended ? "reactivate" : ""}`} disabled={busyUser === user.id} onClick={() => void setSuspended(user, !suspended)}>{busyUser === user.id ? "Saving..." : suspended ? "Reactivate" : "Suspend"}</button>}</td>
            </tr>;
          })}
        </tbody></table>
          {users.length === 0 && overview && <div className="owner-empty">No accounts have been created yet.</div>}
        </div>
      </div>
      <section className="owner-reports">
        <div className="owner-table-heading"><div><h2>Reports & complaints</h2><p>Review user and post reports. Actions are recorded in the audit log.</p></div><select aria-label="Report status filter" value={reportFilter} onChange={(event) => {
          const value = event.target.value;
          if (value === "OPEN" || value === "RESOLVED" || value === "DISMISSED" || value === "ALL") setReportFilter(value);
        }}><option value="OPEN">Open</option><option value="RESOLVED">Resolved</option><option value="DISMISSED">Dismissed</option><option value="ALL">All reports</option></select></div>
        {reports.length === 0 ? <div className="owner-empty">{reportFilter === "OPEN" ? "No open reports." : "No reports found for this filter."}</div> : <div className="owner-report-list">
          {reports.map((report) => <article className="owner-report-card" key={report.id}>
            <div className="owner-report-topline"><span className={`report-status report-${report.status.toLowerCase()}`}>{report.status.toLowerCase()}</span><span>{new Date(report.createdAt).toLocaleString()}</span></div>
            <h3>{report.targetType === "POST" ? "Reported post" : "Reported account"} · {report.reason.replaceAll("_", " ").toLowerCase()}</h3>
            <p className="owner-report-byline">Reported by @{report.reporter.username}{report.reportedUser && ` · @${report.reportedUser.username}`}</p>
            {report.details && <p className="owner-report-details">{report.details}</p>}
            {report.targetType === "POST" && (report.post
              ? <div className="owner-reported-post">{report.post.previewUrl ? <img src={report.post.previewUrl} alt="Reported post preview" /> : <span className="owner-report-no-preview">Preview unavailable</span>}<div><strong>{report.post.mediaType.toLowerCase()} post</strong><p>{report.post.caption || "No caption."}</p></div></div>
              : <p className="owner-report-details">This reported post has already been removed.</p>)}
            {report.status !== "OPEN" && report.resolutionNote && <p className="owner-report-details">Review note: {report.resolutionNote}</p>}
            {report.status === "OPEN" && <div className="owner-report-actions">
              {report.targetType === "POST" && report.post && <button className="suspension-action" disabled={busyReport === report.id} onClick={() => void deleteReportedPost(report)}>{busyReport === report.id ? "Saving..." : "Remove post"}</button>}
              {report.reportedUser && report.reportedUser.role !== "OWNER" && !report.reportedUser.disabledAt && <button className="suspension-action" disabled={busyReport === report.id} onClick={() => void suspendReportedUser(report)}>{busyReport === report.id ? "Saving..." : "Suspend account"}</button>}
              <button className="report-dismiss-action" disabled={busyReport === report.id} onClick={() => void setReportStatus(report, "DISMISSED")}>Dismiss</button>
              <button className="report-resolve-action" disabled={busyReport === report.id} onClick={() => void setReportStatus(report, "RESOLVED")}>Resolve</button>
            </div>}
          </article>)}
        </div>}
      </section>
      <TeamManagementPanel token={token} />
    </section>
  );
}

function TeamManagementPanel({ token }: { token: string }) {
  const [members, setMembers] = useState<TeamMemberData[]>([]);
  const [invitations, setInvitations] = useState<TeamInvitationData[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<TeamRole>("MODERATOR");
  const [permissions, setPermissions] = useState<TeamPermission[]>([]);
  const [inviteUrl, setInviteUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    try {
      const result = await api<{ members: TeamMemberData[]; invitations: TeamInvitationData[] }>("/owner/team", token);
      setMembers(result.members);
      setInvitations(result.invitations);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load team management.");
    }
  }, [token]);
  useEffect(() => { void refresh(); }, [refresh]);

  const createInvitation = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ invitation: TeamInvitationData; acceptUrl: string }>("/owner/team/invitations", token, {
        method: "POST",
        body: JSON.stringify({ email, role, permissions }),
      });
      setInviteUrl(result.acceptUrl);
      setEmail("");
      setNotice("Invitation created. Copy and share the link securely; no email was sent.");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create this invitation.");
    } finally {
      setBusy(false);
    }
  };

  const revokeInvitation = async (invitation: TeamInvitationData) => {
    setBusy(true);
    setError("");
    try {
      await api(`/owner/team/invitations/${encodeURIComponent(invitation.id)}`, token, { method: "DELETE" });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not revoke this invitation.");
    } finally {
      setBusy(false);
    }
  };

  const togglePermission = (permission: TeamPermission) => {
    setPermissions((current) => current.includes(permission)
      ? current.filter((value) => value !== permission)
      : [...current, permission]);
  };

  const copyInvite = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setNotice("Invitation link copied. Share it only with the invited person.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Clipboard access failed. Select and copy the invitation link.");
    }
  };

  return (
    <section className="team-management">
      <div className="owner-table-heading"><div><h2>Team management</h2><p>Only the Super Owner can invite members and assign access. Invitation links expire in 7 days.</p></div></div>
      {error && <div className="owner-error" role="alert">{error}</div>}
      {notice && <div className="team-notice" role="status">{notice}</div>}
      <form className="team-invite-form" onSubmit={(event) => void createInvitation(event)}>
        <label>Email address<input type="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="teammate@example.com" /></label>
        <label>Role<select value={role} onChange={(event) => setRole(event.target.value as TeamRole)}><option value="MODERATOR">Moderator</option><option value="CONTENT_MANAGER">Content Manager</option><option value="SUPPORT_MANAGER">Support Manager</option><option value="ANALYST">Analyst</option></select></label>
        <div className="team-permission-options"><span>Assign permissions</span>{teamPermissionOptions.map((option) => <label key={option.value}><input type="checkbox" checked={permissions.includes(option.value)} onChange={() => togglePermission(option.value)} />{option.label}</label>)}</div>
        <button className="post-submit" disabled={busy || !email.trim()}>{busy ? "Creating..." : "Create invitation"}</button>
      </form>
      {inviteUrl && <div className="team-invite-link"><label htmlFor="team-invite-url">One-time invitation link</label><div><input id="team-invite-url" value={inviteUrl} readOnly onFocus={(event) => event.currentTarget.select()} /><button className="owner-refresh" onClick={() => void copyInvite()}>Copy</button></div></div>}
      <div className="team-subsection"><h3>Active invitations <span>{invitations.length}</span></h3>
        {invitations.length === 0 ? <p className="owner-empty">No active invitations.</p> : invitations.map((invitation) => <article className="team-invitation-row" key={invitation.id}><div><strong>{invitation.email}</strong><span>{invitation.role.replaceAll("_", " ")} · expires {new Date(invitation.expiresAt).toLocaleDateString()}</span></div><button className="report-dismiss-action" disabled={busy} onClick={() => void revokeInvitation(invitation)}>Revoke</button></article>)}
      </div>
      <div className="team-subsection"><h3>Current members <span>{members.length}</span></h3>
        {members.length === 0 ? <p className="owner-empty">No team members yet.</p> : members.map((member) => <TeamMemberEditor key={member.id} token={token} member={member} onChanged={refresh} />)}
      </div>
    </section>
  );
}

function TeamMemberEditor({ token, member, onChanged }: {
  token: string;
  member: TeamMemberData;
  onChanged: () => Promise<void>;
}) {
  const [role, setRole] = useState<TeamRole>(member.role);
  const [permissions, setPermissions] = useState<TeamPermission[]>(member.permissions);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const togglePermission = (permission: TeamPermission) => {
    setPermissions((current) => current.includes(permission)
      ? current.filter((value) => value !== permission)
      : [...current, permission]);
  };
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await api(`/owner/team/${encodeURIComponent(member.id)}`, token, {
        method: "PATCH",
        body: JSON.stringify({ role, permissions }),
      });
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update team permissions.");
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(`Remove @${member.user.username} from the team? Their active sessions will be revoked.`)) return;
    setBusy(true);
    setError("");
    try {
      await api(`/owner/team/${encodeURIComponent(member.id)}`, token, { method: "DELETE" });
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove this team member.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="team-member-row">
      <div className="team-member-heading"><div><strong>{member.user.profile?.fullName ?? member.user.username}</strong><span>@{member.user.username} · {member.user.email ?? "No email address"}</span></div><button className="report-dismiss-action" disabled={busy} onClick={() => void remove()}>Remove</button></div>
      <div className="team-member-access"><label>Role<select value={role} onChange={(event) => setRole(event.target.value as TeamRole)}><option value="MODERATOR">Moderator</option><option value="CONTENT_MANAGER">Content Manager</option><option value="SUPPORT_MANAGER">Support Manager</option><option value="ANALYST">Analyst</option></select></label><div className="team-permission-options">{teamPermissionOptions.map((option) => <label key={option.value}><input type="checkbox" checked={permissions.includes(option.value)} onChange={() => togglePermission(option.value)} />{option.label}</label>)}</div><button className="owner-refresh" disabled={busy} onClick={() => void save()}>{busy ? "Saving..." : "Save access"}</button></div>
      {error && <p className="team-member-error" role="alert">{error}</p>}
    </article>
  );
}

function TeamDashboard({ token }: { token: string }) {
  const [permissions, setPermissions] = useState<TeamPermission[]>([]);
  const [role, setRole] = useState<TeamRole | null>(null);
  const [overview, setOverview] = useState<OwnerOverview | null>(null);
  const [reports, setReports] = useState<OwnerReport[]>([]);
  const [users, setUsers] = useState<OwnerUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyReport, setBusyReport] = useState("");
  const [busyUser, setBusyUser] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const { member } = await api<{ member: { role: TeamRole; permissions: TeamPermission[] } }>("/team/me", token);
      setRole(member.role);
      setPermissions(member.permissions);
      const [summary, reportList, userList] = await Promise.all([
        member.permissions.includes("ANALYTICS_VIEW")
          ? api<OwnerOverview>("/owner/overview", token)
          : Promise.resolve(null),
        member.permissions.includes("REPORTS_REVIEW") || member.permissions.includes("CONTENT_MODERATE")
          ? api<{ reports: OwnerReport[] }>("/owner/reports?status=OPEN", token)
          : Promise.resolve(null),
        member.permissions.includes("USERS_SUSPEND")
          ? api<{ users: OwnerUser[] }>("/owner/users", token)
          : Promise.resolve(null),
      ]);
      setOverview(summary);
      setReports(reportList?.reports ?? []);
      setUsers(userList?.users ?? []);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load your team workspace.");
    } finally {
      setLoading(false);
    }
  }, [token]);
  useEffect(() => { void refresh(); }, [refresh]);

  const review = async (report: OwnerReport, status: "RESOLVED" | "DISMISSED") => {
    setBusyReport(report.id);
    setError("");
    try {
      await api(`/owner/reports/${encodeURIComponent(report.id)}`, token, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update this report.");
    } finally {
      setBusyReport("");
    }
  };

  const moderatePost = async (report: OwnerReport) => {
    if (!report.post || !window.confirm("Remove this reported post and its uploaded media?")) return;
    setBusyReport(report.id);
    setError("");
    try {
      await api(`/owner/posts/${encodeURIComponent(report.targetId)}`, token, { method: "DELETE" });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove this post.");
    } finally {
      setBusyReport("");
    }
  };

  const suspendUser = async (report: OwnerReport) => {
    const user = report.reportedUser;
    if (!user || user.role === "OWNER" || user.disabledAt || !window.confirm(`Suspend @${user.username}?`)) return;
    setBusyReport(report.id);
    setError("");
    try {
      await api(`/owner/users/${encodeURIComponent(user.id)}/suspension`, token, {
        method: "PATCH",
        body: JSON.stringify({ suspended: true }),
      });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not suspend this account.");
    } finally {
      setBusyReport("");
    }
  };

  const setUserSuspension = async (user: OwnerUser, suspended: boolean) => {
    setBusyUser(user.id);
    setError("");
    try {
      await api(`/owner/users/${encodeURIComponent(user.id)}/suspension`, token, {
        method: "PATCH",
        body: JSON.stringify({ suspended }),
      });
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update this account.");
    } finally {
      setBusyUser("");
    }
  };

  return (
    <section className="owner-dashboard team-dashboard">
      <div className="owner-title-row"><div><p className="eyebrow">ASSIGNED ACCESS</p><h1>Team workspace</h1><p>Your role and permissions are assigned by the Super Owner.</p></div><button className="owner-refresh" onClick={() => void refresh()}>Refresh</button></div>
      {error && <div className="owner-error" role="alert">{error}</div>}
      {loading ? <div className="owner-loading">Loading your permissions...</div> : <>
        <div className="team-role-summary"><strong>{role?.replaceAll("_", " ")}</strong><div>{teamPermissionOptions.filter((option) => permissions.includes(option.value)).map((option) => <span key={option.value}>{option.label}</span>)}</div></div>
        {overview && <div className="owner-metrics">{[["Registered users", overview.users], ["Online now", overview.onlineUsers], ["Messages", overview.messages], ["Open reports", overview.openReports]].map(([label, value]) => <article key={label} className="owner-metric"><span>{label}</span><strong>{Number(value).toLocaleString()}</strong></article>)}</div>}
        {permissions.includes("REPORTS_REVIEW") && <section className="owner-reports"><div className="owner-table-heading"><div><h2>Open reports</h2><p>Review reports within your assigned permissions.</p></div></div>
          {reports.length === 0 ? <div className="owner-empty">No open reports.</div> : <div className="owner-report-list">{reports.map((report) => <article className="owner-report-card" key={report.id}>
            <div className="owner-report-topline"><span className="report-status report-open">open</span><span>{new Date(report.createdAt).toLocaleString()}</span></div>
            <h3>{report.targetType === "POST" ? "Reported post" : "Reported account"} · {report.reason.replaceAll("_", " ").toLowerCase()}</h3>
            <p className="owner-report-byline">Reported by @{report.reporter.username}{report.reportedUser && ` · @${report.reportedUser.username}`}</p>
            {report.details && <p className="owner-report-details">{report.details}</p>}
            {report.targetType === "POST" && <div className="owner-reported-post">{report.post?.previewUrl ? <img src={report.post.previewUrl} alt="Reported post preview" /> : <span className="owner-report-no-preview">Preview unavailable</span>}<div><strong>{report.post?.mediaType.toLowerCase() ?? "removed"} post</strong><p>{report.post?.caption || "No caption."}</p></div></div>}
            <div className="owner-report-actions">
              {permissions.includes("CONTENT_MODERATE") && report.targetType === "POST" && report.post && <button className="suspension-action" disabled={busyReport === report.id} onClick={() => void moderatePost(report)}>Remove post</button>}
              {permissions.includes("USERS_SUSPEND") && report.reportedUser && report.reportedUser.role !== "OWNER" && !report.reportedUser.disabledAt && <button className="suspension-action" disabled={busyReport === report.id} onClick={() => void suspendUser(report)}>Suspend account</button>}
              {permissions.includes("REPORTS_REVIEW") && <><button className="report-dismiss-action" disabled={busyReport === report.id} onClick={() => void review(report, "DISMISSED")}>Dismiss</button><button className="report-resolve-action" disabled={busyReport === report.id} onClick={() => void review(report, "RESOLVED")}>Resolve</button></>}
            </div>
          </article>)}</div>}
        </section>}
        {permissions.includes("USERS_SUSPEND") && <section className="owner-users team-users"><div className="owner-table-heading"><div><h2>Account management</h2><p>Suspend or reactivate user accounts. Owner accounts remain protected.</p></div></div><div className="owner-table-wrap"><table><thead><tr><th>PERSON</th><th>USERNAME</th><th>STATUS</th><th>ACTION</th></tr></thead><tbody>{users.map((user) => {
          const suspended = Boolean(user.disabledAt);
          return <tr key={user.id}><td><strong>{user.profile?.fullName ?? user.username}</strong><small>{user.email ?? "Mobile-only account"}</small></td><td>@{user.username}{user.role === "OWNER" && <span className="owner-tag">OWNER</span>}</td><td><span className={`account-status ${suspended ? "suspended" : "active"}`}>{suspended ? "Suspended" : "Active"}</span></td><td>{user.role === "OWNER" ? <span className="protected-label">Protected</span> : <button className={`suspension-action ${suspended ? "reactivate" : ""}`} disabled={busyUser === user.id} onClick={() => void setUserSuspension(user, !suspended)}>{busyUser === user.id ? "Saving..." : suspended ? "Reactivate" : "Suspend"}</button>}</td></tr>;
        })}</tbody></table>{users.length === 0 && <div className="owner-empty">No accounts found.</div>}</div></section>}
        {permissions.length === 0 && <div className="team-no-permissions">No actions are assigned to your account yet. Contact the Super Owner if you need access.</div>}
      </>}
    </section>
  );
}

function encodeMonoWav(chunks: Float32Array[], sourceSampleRate: number) {
  const sourceLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  if (!sourceLength || !Number.isFinite(sourceSampleRate) || sourceSampleRate <= 0) {
    throw new Error("No usable microphone audio was captured.");
  }
  const source = new Float32Array(sourceLength);
  let offset = 0;
  for (const chunk of chunks) {
    source.set(chunk, offset);
    offset += chunk.length;
  }
  const sampleRate = 16_000;
  const sampleCount = Math.floor(sourceLength * sampleRate / sourceSampleRate);
  const dataLength = sampleCount * 2;
  const wav = new ArrayBuffer(44 + dataLength);
  const view = new DataView(wav);
  const writeText = (index: number, value: string) => {
    for (let char = 0; char < value.length; char += 1) view.setUint8(index + char, value.charCodeAt(char));
  };
  writeText(0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, dataLength, true);
  for (let index = 0; index < sampleCount; index += 1) {
    const position = index * sourceSampleRate / sampleRate;
    const left = Math.min(Math.floor(position), sourceLength - 1);
    const right = Math.min(left + 1, sourceLength - 1);
    const fraction = position - left;
    const sample = Math.max(-1, Math.min(1, source[left] * (1 - fraction) + source[right] * fraction));
    view.setInt16(44 + index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Blob([wav], { type: "audio/wav" });
}

function formatDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

function formatTime(value: string) {
  const date = new Date(value);
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function AuthScreen({ mode, setMode, onSuccess, error, clearError }: {
  mode: "login" | "register" | "otp"; setMode: (value: "login" | "register" | "otp") => void;
  onSuccess: (token: string, user: User) => void; error: string; clearError: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [forgotPassword, setForgotPassword] = useState(false);
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotNotice, setForgotNotice] = useState("");
  const [resetToken, setResetToken] = useState(() => new URLSearchParams(window.location.search).get("reset_token") ?? "");
  const [resetComplete, setResetComplete] = useState(false);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const [otpIntent, setOtpIntent] = useState<"LOGIN" | "REGISTER">("LOGIN");
  const [otpPhone, setOtpPhone] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [resendSeconds, setResendSeconds] = useState(0);

  useEffect(() => {
    if (!resetToken) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("reset_token");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, [resetToken]);

  useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = window.setTimeout(() => setResendSeconds((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendSeconds]);

  const requestOtp = async () => {
    setBusy(true);
    setFormError("");
    clearError();
    try {
      await api("/auth/otp/request", undefined, {
        method: "POST",
        body: JSON.stringify({ phoneNumber: otpPhone, intent: otpIntent }),
      });
      setOtpSent(true);
      setOtpCode("");
      setResendSeconds(60);
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Could not request an OTP.");
    } finally {
      setBusy(false);
    }
  };

  const verifyOtpCode = async () => {
    setBusy(true);
    setFormError("");
    clearError();
    try {
      const result = await api<{ token: string; user: User }>("/auth/otp/verify", undefined, {
        method: "POST",
        body: JSON.stringify({
          phoneNumber: otpPhone,
          otp: otpCode,
          intent: otpIntent,
          ...(otpIntent === "REGISTER" ? { username: otpUsername, fullName: otpFullName } : {}),
        }),
      });
      onSuccess(result.token, result.user);
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Could not verify the OTP.");
    } finally {
      setBusy(false);
    }
  };
  const [otpUsername, setOtpUsername] = useState("");
  const [otpFullName, setOtpFullName] = useState("");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setFormError("");
    clearError();
    const data = new FormData(event.currentTarget);
    const payload = Object.fromEntries(data.entries());
    try {
      const result = await api<{ token: string; user: User }>(`/auth/${mode === "register" ? "register" : "login"}`, undefined, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      onSuccess(result.token, result.user);
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Could not sign in.");
    } finally {
      setBusy(false);
    }
  };
  const requestPasswordReset = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setFormError("");
    setForgotNotice("");
    try {
      const result = await api<{ message: string }>("/auth/password/forgot", undefined, {
        method: "POST",
        body: JSON.stringify({ email: forgotEmail }),
      });
      setForgotNotice(result.message);
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Could not request a password reset.");
    } finally {
      setBusy(false);
    }
  };
  const resetPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = String(data.get("newPassword") ?? "");
    const confirmPassword = String(data.get("confirmPassword") ?? "");
    if (password !== confirmPassword) {
      setFormError("The passwords do not match.");
      return;
    }
    setBusy(true);
    setFormError("");
    try {
      await api("/auth/password/reset", undefined, {
        method: "POST",
        body: JSON.stringify({ token: resetToken, password }),
      });
      setResetToken("");
      setResetComplete(true);
    } catch (cause) {
      setFormError(cause instanceof Error ? cause.message : "Could not reset the password.");
    } finally {
      setBusy(false);
    }
  };
  const backToSignIn = () => {
    setForgotPassword(false);
    setResetComplete(false);
    setMode("login");
    setFormError("");
    setForgotNotice("");
    clearError();
  };
  return (
    <div className="auth-page">
      <div className="auth-left">
        <div className="auth-brand"><div className="brand-mark"><MessageCircle size={21} strokeWidth={2.5} /></div><strong>connect<span>.</span></strong></div>
        <div className="auth-story"><div className="auth-eyebrow"><span /> A little more connected</div><h1>Good conversations<br />change everything.</h1><p>A place to find your people, share a thought, and feel a little less far apart.</p><div className="auth-doodle"><div className="doodle-card card-one"><span className="doodle-avatar d-av-1">✦</span><div><i /><i /></div></div><div className="doodle-card card-two"><span className="doodle-avatar d-av-2">✳</span><div><i /><i /></div></div><span className="doodle-star star-a">✳</span><span className="doodle-star star-b">✦</span><span className="doodle-circle" /></div></div>
        <div className="auth-bottom"><span>MADE FOR REAL CONNECTIONS</span><span>Made for connection across India.</span></div>
      </div>
      <div className="auth-right">
        <div className="auth-card">
          <div className="mobile-auth-brand"><div className="brand-mark"><MessageCircle size={21} /></div><strong>connect<span>.</span></strong></div>
          <p className="eyebrow">{resetComplete || resetToken || forgotPassword ? "ACCOUNT RECOVERY" : mode === "register" ? "YOUR NEXT CHAPTER" : mode === "otp" ? "PHONE VERIFICATION" : "WELCOME BACK"}</p>
          <h2>{resetComplete ? "Password updated." : resetToken ? "Choose a new password." : forgotPassword ? "Reset your password." : mode === "register" ? "Make yourself at home." : mode === "otp" ? "Sign in with your number." : "It's good to see you."}</h2>
          <p className="auth-subtitle">{resetComplete ? "Your password has been changed. Sign in with the new one." : resetToken ? "Choose a new password for your account." : forgotPassword ? "Enter the email address linked to your account." : mode === "register" ? "Create your account and start meeting people." : mode === "otp" ? "We’ll send a one-time code to your Indian mobile number." : "Sign in and pick up right where you left off."}</p>
          {resetComplete ? (
            <div className="auth-recovery-result">
              <div className="auth-success">Your password was reset successfully.</div>
              <button className="auth-submit" type="button" onClick={backToSignIn}>Back to sign in <ArrowUpRight size={16} /></button>
            </div>
          ) : resetToken ? (
            <form onSubmit={(event) => void resetPassword(event)}>
              <label htmlFor="newPassword">New password</label>
              <input id="newPassword" name="newPassword" type="password" autoComplete="new-password" placeholder="At least 8 characters" required minLength={8} maxLength={72} />
              <label htmlFor="confirmPassword">Confirm new password</label>
              <input id="confirmPassword" name="confirmPassword" type="password" autoComplete="new-password" placeholder="Enter it again" required minLength={8} maxLength={72} />
              {formError && <div className="auth-error" role="alert">{formError}</div>}
              <button className="auth-submit" disabled={busy}>{busy ? "One moment..." : "Reset password"} <ArrowUpRight size={16} /></button>
              <p className="auth-switch"><button type="button" onClick={backToSignIn}>Back to sign in</button></p>
            </form>
          ) : forgotPassword ? (
            <form onSubmit={(event) => void requestPasswordReset(event)}>
              <label htmlFor="forgotEmail">Email address</label>
              <input id="forgotEmail" type="email" autoComplete="email" placeholder="you@example.com" value={forgotEmail} onChange={(event) => setForgotEmail(event.target.value)} required maxLength={254} />
              {formError && <div className="auth-error" role="alert">{formError}</div>}
              {forgotNotice && <div className="auth-success" role="status">{forgotNotice}</div>}
              <button className="auth-submit" disabled={busy}>{busy ? "One moment..." : "Send reset link"} <ArrowUpRight size={16} /></button>
              <p className="auth-switch">Remembered it? <button type="button" onClick={backToSignIn}>Back to sign in</button></p>
            </form>
          ) : mode === "otp" ? (
            <form onSubmit={(event) => { event.preventDefault(); if (otpSent) void verifyOtpCode(); else void requestOtp(); }}>
              <div className="otp-intent-toggle" role="group" aria-label="Mobile authentication action">
                <button type="button" className={otpIntent === "LOGIN" ? "selected" : ""} onClick={() => { setOtpIntent("LOGIN"); setOtpSent(false); setOtpCode(""); }}>Sign in</button>
                <button type="button" className={otpIntent === "REGISTER" ? "selected" : ""} onClick={() => { setOtpIntent("REGISTER"); setOtpSent(false); setOtpCode(""); }}>Create account</button>
              </div>
              <label htmlFor="otpPhone">Indian mobile number</label>
              <input id="otpPhone" type="tel" inputMode="tel" autoComplete="tel" placeholder="+91 9876543210" value={otpPhone} onChange={(event) => { setOtpPhone(event.target.value); setOtpSent(false); setOtpCode(""); }} required />
              {otpIntent === "REGISTER" && <>
                <label htmlFor="otpFullName">Your name</label>
                <input id="otpFullName" value={otpFullName} onChange={(event) => setOtpFullName(event.target.value)} required maxLength={80} placeholder="How should we call you?" />
                <label htmlFor="otpUsername">Username</label>
                <input id="otpUsername" value={otpUsername} onChange={(event) => setOtpUsername(event.target.value)} required minLength={3} maxLength={24} pattern="[A-Za-z0-9_]+" placeholder="Choose a username" />
              </>}
              {otpSent && <>
                <label htmlFor="otpCode">6-digit verification code</label>
                <input id="otpCode" value={otpCode} onChange={(event) => setOtpCode(event.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required maxLength={6} />
              </>}
              {(formError || error) && <div className="auth-error">{formError || error}</div>}
              <button className="auth-submit" disabled={busy || (otpSent && otpCode.length !== 6)}>{busy ? "One moment..." : otpSent ? "Verify and continue" : "Send OTP"} <ArrowUpRight size={16} /></button>
              {otpSent && <button className="resend-otp" type="button" disabled={busy || resendSeconds > 0} onClick={() => void requestOtp()}>{resendSeconds > 0 ? `Resend available in ${resendSeconds}s` : "Resend OTP"}</button>}
              <p className="auth-switch">Prefer email? <button type="button" onClick={() => { setMode("login"); setFormError(""); clearError(); }}>Sign in with email</button></p>
            </form>
          ) : (
            <form onSubmit={(event) => void submit(event)}>
              {mode === "register" && <><label htmlFor="fullName">Your name</label><input id="fullName" name="fullName" placeholder="How should we call you?" required maxLength={80} /><label htmlFor="username">Username</label><input id="username" name="username" placeholder="Choose a username" required minLength={3} maxLength={24} pattern="[A-Za-z0-9_]+" /></>}
              <label htmlFor="email">Email address</label><input ref={emailInputRef} id="email" name="email" type="email" placeholder="you@example.com" autoComplete="email" required maxLength={254} />
              <label className="password-label" htmlFor="password"><span>Password</span>{mode === "login" && <button type="button" onClick={() => { setForgotEmail(emailInputRef.current?.value ?? ""); setForgotPassword(true); setFormError(""); setForgotNotice(""); clearError(); }}>Forgot password?</button>}</label>
              <input id="password" name="password" type="password" placeholder={mode === "register" ? "At least 8 characters" : "Enter your password"} autoComplete={mode === "register" ? "new-password" : "current-password"} required minLength={mode === "register" ? 8 : 1} maxLength={72} />
              {(formError || error) && <div className="auth-error">{formError || error}</div>}
              <button className="auth-submit" disabled={busy}>{busy ? "One moment..." : mode === "register" ? "Create your account" : "Sign in"} <ArrowUpRight size={16} /></button>
              <p className="auth-switch">{mode === "register" ? "Already part of the community?" : "New to Connect?"} <button type="button" onClick={() => { setMode(mode === "register" ? "login" : "register"); setFormError(""); clearError(); }}>{mode === "register" ? "Sign in" : "Create an account"}</button></p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
