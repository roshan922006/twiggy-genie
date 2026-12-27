import { useEffect, useRef, useState, type FormEvent } from "react";
import "./App.css";

const API_BASE = (import.meta.env.VITE_API_URL || "http://localhost:3000").replace(/\/+$/, "");

type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
type ApiStatus = "checking" | "online" | "offline";

interface ToolTrace {
  name: string;
  args: Record<string, unknown>;
  resultSummary: string;
}

interface Message {
  role: "user" | "assistant";
  content: string;
  toolCalls?: ToolTrace[];
}

interface CartItem {
  dish_id: string;
  name: string;
  price: number | string;
  quantity: number;
  restaurant_name?: string;
}

interface CartState {
  items: CartItem[];
  total_amount: number | string;
}

interface OrderState {
  id: string;
  status: string;
  total_amount: number | string;
}

const welcomeMessage: Message = {
  role: "assistant",
  content:
    "Hi, I'm Twiggy Genie. Tell me what you're craving and I'll help you find something that fits your preferences. I'll show you an order preview before placing anything.",
};

function formatRupees(amount: number | string): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(Number(amount) || 0);
}

async function getApiStatus(): Promise<ApiStatus> {
  try {
    const response = await fetch(`${API_BASE}/health`, {
      signal: AbortSignal.timeout(3500),
    });
    return response.ok ? "online" : "offline";
  } catch {
    return "offline";
  }
}

export default function App() {
  const [token, setToken] = useState(() => localStorage.getItem("twiggy_token") || "");
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [address, setAddress] = useState("");
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [diet, setDiet] = useState<Diet>("veg");
  const [allergensText, setAllergensText] = useState("");
  const [budget, setBudget] = useState(500);
  const [messages, setMessages] = useState<Message[]>([welcomeMessage]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [error, setError] = useState("");
  const [apiStatus, setApiStatus] = useState<ApiStatus>("checking");
  const [cart, setCart] = useState<CartState>({ items: [], total_amount: 0 });
  const [order, setOrder] = useState<OrderState | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  async function refreshCart(activeToken = token) {
    if (!activeToken) return;
    const response = await fetch(`${API_BASE}/api/cart`, {
      headers: { Authorization: `Bearer ${activeToken}` },
    });
    if (!response.ok) {
      throw new Error("Could not refresh the cart.");
    }
    setCart(await response.json() as CartState);
  }

  useEffect(() => {
    let active = true;
    const check = () => {
      void getApiStatus().then((status) => {
        if (active) setApiStatus(status);
      });
    };
    check();
    const timer = window.setInterval(check, 15000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (!token) return;
    let active = true;
    fetch(`${API_BASE}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((response) => {
        if (!response.ok) throw new Error("Session expired. Please sign in again.");
        return refreshCart(token);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        localStorage.removeItem("twiggy_token");
        setToken("");
        setError(cause instanceof Error ? cause.message : "Could not restore your session.");
      });
    return () => {
      active = false;
    };
  }, [token]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  const orderId = order?.id;
  const orderStatus = order?.status;

  useEffect(() => {
    if (!token || !orderId || orderStatus === "DELIVERED" || orderStatus === "CANCELLED") return;
    const timer = window.setInterval(async () => {
      try {
        const response = await fetch(`${API_BASE}/api/orders/${encodeURIComponent(orderId)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (response.ok) {
          const data = await response.json() as { order: OrderState };
          setOrder(data.order);
        }
      } catch {
        setError("Order status could not be refreshed.");
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [orderId, orderStatus, token]);

  async function authRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (authMode === "signup" && Boolean(latitude.trim()) !== Boolean(longitude.trim())) {
      setError("Enter both latitude and longitude, or leave both empty.");
      return;
    }
    if (apiStatus !== "online") {
      setError(
        "The API is unavailable. Start the backend after setting a valid SUPABASE_DATABASE_URL or DATABASE_URL in the project .env file."
      );
      return;
    }
    setAuthLoading(true);
    setError("");

    const allergens = allergensText.split(",").map((allergen) => allergen.trim()).filter(Boolean);
    const body = authMode === "signup"
      ? {
          email,
          password,
          name: name.trim(),
          city: city.trim(),
          address: address.trim() || undefined,
          lat: latitude.trim() ? Number(latitude) : undefined,
          lng: longitude.trim() ? Number(longitude) : undefined,
          diet,
          allergens,
          default_budget: Number(budget),
        }
      : { email, password };

    try {
      const response = await fetch(`${API_BASE}/api/auth/${authMode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      let data: { token?: string; error?: string };
      try {
        data = await response.json() as { token?: string; error?: string };
      } catch {
        throw new Error("The API returned an unreadable response. Check the backend logs.");
      }
      if (!response.ok || !data.token) {
        throw new Error(data.error || "Authentication failed.");
      }
      localStorage.setItem("twiggy_token", data.token);
      setToken(data.token);
      setPassword("");
    } catch (cause) {
      setError(
        cause instanceof TypeError
          ? `Can't reach the API at ${API_BASE}. Check that the backend is running.`
          : cause instanceof Error
            ? cause.message
            : "Authentication failed."
      );
    } finally {
      setAuthLoading(false);
    }
  }

  function signOut() {
    localStorage.removeItem("twiggy_token");
    setToken("");
    setMessages([welcomeMessage]);
    setCart({ items: [], total_amount: 0 });
    setOrder(null);
    setError("");
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = input.trim();
    if (!content || !token || loading) return;

    const userMessage: Message = { role: "user", content };
    setMessages((current) => [...current, userMessage]);
    setInput("");
    setLoading(true);
    setError("");

    try {
      const response = await fetch(`${API_BASE}/api/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          message: content,
          history: messages.slice(-10).map(({ role, content: messageContent }) => ({
            role,
            content: messageContent,
          })),
        }),
      });
      const data = await response.json() as {
        reply?: string;
        error?: string;
        toolCalls?: ToolTrace[];
        cart?: CartState | null;
        activeOrder?: OrderState | null;
      };
      if (!response.ok) throw new Error(data.error || "The assistant request failed.");

      setMessages((current) => [
        ...current,
        {
          role: "assistant",
          content: data.reply || "I couldn't complete that request.",
          toolCalls: data.toolCalls,
        },
      ]);
      if (data.cart) setCart(data.cart);
      if (data.activeOrder) setOrder(data.activeOrder);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The assistant request failed.");
      setMessages((current) => [
        ...current,
        { role: "assistant", content: "I couldn't reach the assistant. Please try again." },
      ]);
    } finally {
      setLoading(false);
    }
  }

  if (!token) {
    return (
      <main className="auth-page">
        <section className="auth-card">
          <div className="brand-mark" aria-hidden="true">t</div>
          <p className="eyebrow">YOUR FOOD, YOUR WAY</p>
          <h1>Twiggy Genie</h1>
          <p className="muted">Find food that fits your taste, budget, and dietary needs.</p>

          <div className={`service-banner ${apiStatus}`} role="status" aria-live="polite">
            <span className="service-dot" />
            {apiStatus === "checking" && <span>Checking the Twiggy API…</span>}
            {apiStatus === "online" && <span>Service is ready</span>}
            {apiStatus === "offline" && (
              <>
                <span>
                  API unavailable. Start the backend and configure a valid SUPABASE_DATABASE_URL or DATABASE_URL.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setApiStatus("checking");
                    void getApiStatus().then(setApiStatus);
                  }}
                  aria-label="Retry API connection"
                >
                  Retry
                </button>
              </>
            )}
          </div>

          <div className="auth-tabs" role="tablist" aria-label="Account options">
            <button
              type="button"
              role="tab"
              aria-selected={authMode === "login"}
              className={authMode === "login" ? "selected" : ""}
              onClick={() => { setAuthMode("login"); setError(""); }}
            >
              Log in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === "signup"}
              className={authMode === "signup" ? "selected" : ""}
              onClick={() => { setAuthMode("signup"); setError(""); }}
            >
              Create account
            </button>
          </div>

          <form className="auth-form" onSubmit={authRequest}>
            <label>
              Email
              <input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
            </label>
            <label>
              Password
              <input
                type="password"
                autoComplete={authMode === "signup" ? "new-password" : "current-password"}
                minLength={authMode === "signup" ? 6 : undefined}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </label>
            {authMode === "signup" && (
              <>
                <label>
                  Name
                  <input value={name} onChange={(event) => setName(event.target.value)} required />
                </label>
                <label>
                  Delivery address <span className="optional">(optional)</span>
                  <input value={address} onChange={(event) => setAddress(event.target.value)} autoComplete="street-address" />
                </label>
                <div className="form-row">
                  <label>
                    City
                    <input value={city} onChange={(event) => setCity(event.target.value)} required />
                  </label>
                  <label>
                    Diet
                    <select value={diet} onChange={(event) => setDiet(event.target.value as Diet)}>
                      <option value="veg">Vegetarian</option>
                      <option value="jain">Jain</option>
                      <option value="eggetarian">Eggetarian</option>
                      <option value="nonveg">Non-vegetarian</option>
                    </select>
                  </label>
                </div>
                <div className="form-row">
                  <label>
                    Latitude <span className="optional">(optional)</span>
                    <input type="number" min={-90} max={90} step="any" value={latitude} onChange={(event) => setLatitude(event.target.value)} />
                  </label>
                  <label>
                    Longitude <span className="optional">(optional)</span>
                    <input type="number" min={-180} max={180} step="any" value={longitude} onChange={(event) => setLongitude(event.target.value)} />
                  </label>
                </div>
                <p className="auth-footnote">Add both coordinates for a more precise delivery-time estimate; otherwise your city center is used.</p>
                <label>
                  Allergens <span className="optional">(comma separated)</span>
                  <input value={allergensText} onChange={(event) => setAllergensText(event.target.value)} placeholder="e.g. peanuts, shellfish" />
                </label>
                <label>
                  Default budget (₹)
                  <input type="number" min={1} step={1} value={budget} onChange={(event) => setBudget(Number(event.target.value))} required />
                </label>
              </>
            )}
            {error && <p className="error-message" role="alert">{error}</p>}
            <button className="primary-button full-width" type="submit" disabled={authLoading || apiStatus !== "online"}>
              {authLoading ? "Please wait…" : apiStatus !== "online" ? "Waiting for API" : authMode === "login" ? "Log in" : "Create account"}
            </button>
            <p className="auth-footnote">Your dietary and allergen preferences are checked before items can be added.</p>
          </form>
        </section>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark small" aria-hidden="true">t</div>
          <div>
            <strong>Twiggy Genie</strong>
            <span>Your personal food companion</span>
          </div>
        </div>
        <button className="quiet-button" type="button" onClick={signOut}>Sign out</button>
      </header>

      <div className="workspace">
        <section className="chat-panel" aria-label="Chat with Twiggy Genie">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">THE GENIE</p>
              <h1>What sounds good?</h1>
            </div>
            <span className="online-indicator">Ready to help</span>
          </div>

          <div className="conversation" aria-live="polite">
            {messages.map((message, index) => (
              <article className={`message ${message.role}`} key={`${message.role}-${index}`}>
                <div className="message-avatar" aria-hidden="true">{message.role === "assistant" ? "t" : "you"}</div>
                <div className="message-body">
                  <div className="message-meta">{message.role === "assistant" ? "Twiggy Genie" : "You"}</div>
                  <p>{message.content}</p>
                  {message.toolCalls && message.toolCalls.length > 0 && (
                    <details className="tool-traces">
                      <summary>{message.toolCalls.length} tool {message.toolCalls.length === 1 ? "call" : "calls"}</summary>
                      {message.toolCalls.map((tool, toolIndex) => (
                        <div className="tool-trace" key={`${tool.name}-${toolIndex}`}>
                          <strong>{tool.name}</strong>
                          <code>{JSON.stringify(tool.args)}</code>
                          <span>{tool.resultSummary}</span>
                        </div>
                      ))}
                    </details>
                  )}
                </div>
              </article>
            ))}
            {loading && <div className="typing-indicator"><span /> <span /> <span /> Genie is thinking</div>}
            <div ref={messagesEndRef} />
          </div>

          {error && <p className="inline-error" role="alert">{error}</p>}
          <form className="composer" onSubmit={sendMessage}>
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Try “a Jain lunch under ₹400” or reply “yes” to confirm"
              aria-label="Your message"
              disabled={loading}
            />
            <button className="primary-button" type="submit" disabled={loading || !input.trim()}>
              {loading ? "…" : "Send"}
            </button>
          </form>
          <p className="consent-note">Orders are placed only after you confirm the preview.</p>
        </section>

        <aside className="side-panel" aria-label="Order details">
          <section className="side-card">
            <div className="side-card-heading">
              <div>
                <p className="eyebrow">YOUR SELECTION</p>
                <h2>Live cart</h2>
              </div>
              <span className="item-count">{cart.items.length}</span>
            </div>
            {cart.items.length === 0 ? (
              <div className="empty-state">
                <span aria-hidden="true">✳</span>
                <p>Your cart is waiting for something delicious.</p>
              </div>
            ) : (
              <>
                <div className="cart-items">
                  {cart.items.map((item) => (
                    <div className="cart-item" key={item.dish_id}>
                      <div>
                        <strong>{item.name}</strong>
                        {item.restaurant_name && <span>{item.restaurant_name}</span>}
                        <small>Qty {item.quantity}</small>
                      </div>
                      <span>{formatRupees(Number(item.price) * item.quantity)}</span>
                    </div>
                  ))}
                </div>
                <div className="cart-total">
                  <span>Estimated total</span>
                  <strong>{formatRupees(cart.total_amount)}</strong>
                </div>
              </>
            )}
          </section>

          <section className="side-card">
            <div className="side-card-heading">
              <div>
                <p className="eyebrow">DELIVERY</p>
                <h2>Order tracker</h2>
              </div>
              {order && <span className={`status-pill ${order.status.toLowerCase()}`}>{order.status.replaceAll("_", " ")}</span>}
            </div>
            {order ? (
              <div className="order-summary">
                <p>Your order is being tracked.</p>
                <div><span>Order</span><strong>{order.id}</strong></div>
                <div><span>Total</span><strong>{formatRupees(order.total_amount)}</strong></div>
                <div className="status-track" aria-label={`Current status: ${order.status.replaceAll("_", " ")}`}>
                  <span className={order.status !== "CANCELLED" ? "complete" : ""} />
                  <span className={["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"].includes(order.status) ? "complete" : ""} />
                  <span className={order.status === "DELIVERED" ? "complete" : ""} />
                </div>
                <small>Updates every few seconds</small>
              </div>
            ) : (
              <div className="empty-state compact">
                <p>Once you place an order, its progress will appear here.</p>
              </div>
            )}
          </section>
          <p className="safety-note">Diet and allergen checks are applied before dishes can be added.</p>
        </aside>
      </div>
    </main>
  );
}
