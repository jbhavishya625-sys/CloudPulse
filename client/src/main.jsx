import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

const API_BASE = `${import.meta.env.VITE_API_URL || 'http://localhost:4000'}/api`;

function CloudArt() {
  return (
    <div className="cloud-art" aria-hidden="true">
      <div className="orbit orbit-one" />
      <div className="orbit orbit-two" />
      <div className="platform" />
      <div className="server-stack">
        {[0, 1, 2].map((item) => (
          <div className="server-unit" key={item}><i /><i /><span /></div>
        ))}
      </div>
      <div className="floating-cloud"><i /><i /><i /></div>
      <div className="health-cube">✓</div>
      <div className="spark spark-one">✦</div>
      <div className="spark spark-two">✦</div>
    </div>
  );
}

function StatCard({ label, value, icon, colorClass }) {
  return (
    <article>
      <span aria-hidden="true" className={`metric-icon ${colorClass}`}>{icon}</span>
      <p>{label}</p>
      <strong>{value}</strong>
    </article>
  );
}

function ServiceCard({ service, onDelete, deleting }) {
  return (
    <article className="service">
      <div className="heading">
        <div className="service-title">
          <b>{service.name}</b>
          <a href={service.url} target="_blank" rel="noreferrer">{service.url}</a>
        </div>
        <div className="service-actions">
          <span className={`status ${service.state}`} aria-label={`Status: ${service.state}`}>
            {service.state}
          </span>
          <button
            className="delete-button"
            onClick={() => onDelete(service)}
            disabled={deleting}
            aria-label={`Delete monitor for ${service.name}`}
          >
            Delete
          </button>
        </div>
      </div>

      <div className="service-metrics">
        <span>Uptime: <b>{service.uptime == null ? '—' : `${service.uptime.toFixed(1)}%`}</b></span>
        <span>Avg. latency: <b>{service.averageLatency == null ? '—' : `${service.averageLatency} ms`}</b></span>
        <span>Checks: <b>{service.checks.length}</b></span>
        <span>
          Last checked:{' '}
          <b>{service.lastCheckedAt ? new Date(service.lastCheckedAt).toLocaleTimeString() : 'Waiting'}</b>
        </span>
      </div>

      <div className="bars" aria-label={`Check history for ${service.name}`}>
        {service.checks.length === 0 && <span className="no-checks">No check history yet</span>}
        {service.checks.slice(0, 40).reverse().map((check) => (
          <span
            key={check._id}
            className={check.up ? 'up' : 'down'}
            title={`${check.status || 'No response'} · ${check.latency} ms`}
            role="img"
            aria-label={check.up ? 'Up' : 'Down'}
          />
        ))}
      </div>
    </article>
  );
}

function IncidentRow({ incident, onAcknowledge, acknowledging }) {
  return (
    <article className="incident heading">
      <div>
        <b>{incident.name} unavailable</b>
        <p>
          {new Date(incident.createdAt).toLocaleString()} ·{' '}
          <span className={`incident-state ${incident.state}`}>{incident.state}</span>
        </p>
        {incident.resolvedAt && <p>Resolved: {new Date(incident.resolvedAt).toLocaleString()}</p>}
      </div>
      {incident.state === 'open' && (
        <button
          className="secondary"
          onClick={() => onAcknowledge(incident._id)}
          disabled={acknowledging}
          aria-label={`Acknowledge incident for ${incident.name}`}
        >
          Acknowledge
        </button>
      )}
    </article>
  );
}

function AuthScreen({ onSuccess }) {
  const [mode, setMode] = useState('login');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setLoading(true);
    setError('');
    const form = event.currentTarget;
    const payload = Object.fromEntries(new FormData(form));

    try {
      const response = await fetch(`${API_BASE}/auth/${mode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      sessionStorage.setItem('token', data.token);
      onSuccess(data.token, mode === 'register');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="auth" aria-label="Sign in or create an account">
      <CloudArt />
      <span className="eyebrow">OPERATIONS CONSOLE</span>
      <h1>Know when things go down.</h1>
      <p>Monitor public HTTPS endpoints, track reliability and respond to incidents.</p>

      {error && <p role="alert" className="error">{error}</p>}

      <form onSubmit={handleSubmit} noValidate>
        <label>
          Email address
          <input
            name="email"
            type="email"
            autoComplete="email"
            required
            maxLength="254"
            aria-required="true"
          />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            minLength="8"
            maxLength="72"
            required
            aria-required="true"
          />
        </label>
        <button type="submit" disabled={loading}>
          {loading ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
        </button>
      </form>

      <button
        className="secondary"
        onClick={() => {
          setMode(mode === 'login' ? 'register' : 'login');
          setError('');
        }}
      >
        {mode === 'login' ? 'Create an account' : 'Back to sign in'}
      </button>
    </section>
  );
}

function Dashboard({ token, onSignOut }) {
  const [services, setServices] = useState([]);
  const [incidents, setIncidents] = useState([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [acknowledging, setAcknowledging] = useState(false);
  const [dataLoaded, setDataLoaded] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);

  const api = useCallback(async (path, method = 'GET', body) => {
    let response;
    try {
      response = await fetch(`${API_BASE}${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          Authorization: `Bearer ${token}`,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new Error('Unable to reach the CloudPulse API. Check your connection and server status.');
    }

    const data = await response.json().catch(() => ({}));

    if (response.status === 401) {
      onSignOut('Your session expired. Please sign in again.');
      throw new Error('Session expired');
    }

    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  }, [onSignOut, token]);

  useEffect(() => {
    if (!notice) return undefined;
    const id = setTimeout(() => setNotice(''), 6_000);
    return () => clearTimeout(id);
  }, [notice]);

  const refresh = useCallback(async () => {
    try {
      const [serviceData, incidentData] = await Promise.all([
        api('/services'),
        api('/incidents'),
      ]);
      setServices(serviceData);
      setIncidents(incidentData);
      setLastUpdated(new Date());
      setError('');
    } catch (err) {
      if (err.message !== 'Session expired') setError(err.message);
    } finally {
      setDataLoaded(true);
    }
  }, [api]);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), 15_000);
    return () => window.clearInterval(id);
  }, [refresh]);

  async function handleAddService(event) {
    event.preventDefault();
    setLoading(true);
    setError('');
    setNotice('');
    const form = event.currentTarget;
    const payload = Object.fromEntries(new FormData(form));
    try {
      await api('/services', 'POST', payload);
      form.reset();
      setNotice('Monitor added. The first health check will run within 60 seconds.');
      await refresh();
    } catch (err) {
      if (err.message !== 'Session expired') setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleDelete(service) {
    if (!window.confirm(`Delete the monitor "${service.name}" and its full check and incident history?`)) return;
    setDeleting(true);
    setError('');
    setNotice('');
    try {
      await api(`/services/${service._id}`, 'DELETE');
      setNotice(`${service.name} was deleted.`);
      await refresh();
    } catch (err) {
      if (err.message !== 'Session expired') setError(err.message);
    } finally {
      setDeleting(false);
    }
  }

  async function handleAcknowledge(id) {
    setAcknowledging(true);
    setError('');
    try {
      await api(`/incidents/${id}`, 'PATCH');
      setNotice('Incident acknowledged.');
      await refresh();
    } catch (err) {
      if (err.message !== 'Session expired') setError(err.message);
    } finally {
      setAcknowledging(false);
    }
  }

  const activeIncidents = incidents.filter((incident) => incident.state !== 'resolved').length;
  const operationalServices = services.filter((service) => service.state === 'up').length;
  const measuredLatencies = services.map((service) => service.averageLatency).filter(Number.isFinite);
  const averageLatency = measuredLatencies.length
    ? Math.round(measuredLatencies.reduce((sum, latency) => sum + latency, 0) / measuredLatencies.length)
    : null;
  const searchTerm = search.trim().toLowerCase();
  const filteredServices = services.filter((service) => service.name.toLowerCase().includes(searchTerm));

  return (
    <>
      <header>
        <div className="brand">◈ CloudPulse <small>/ Infrastructure observability</small></div>
        <button className="button-quiet" onClick={() => onSignOut()}>Sign out</button>
      </header>

      {error && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="notice">{notice}</p>}

      <section className="hero heading" aria-label="Overview">
        <div>
          <span className="eyebrow">LIVE OPERATIONS</span>
          <h1>Infrastructure overview</h1>
          <p>Automated checks run every minute. This dashboard refreshes every 15 seconds.</p>
          <p className="updated">
            Last updated: {lastUpdated ? lastUpdated.toLocaleTimeString() : 'Loading…'}
          </p>
        </div>
        <button onClick={() => void refresh()} aria-label="Refresh dashboard">↻ Refresh</button>
        <CloudArt />
      </section>

      <div className="stats" role="region" aria-label="Summary statistics">
        <StatCard label="Monitored services" value={services.length} icon="▤" colorClass="metric-0" />
        <StatCard label="Operational" value={operationalServices} icon="✓" colorClass="metric-1" />
        <StatCard label="Active incidents" value={activeIncidents} icon="!" colorClass="metric-2" />
        <StatCard
          label="Average latency"
          value={averageLatency === null ? '—' : `${averageLatency} ms`}
          icon="◷"
          colorClass="metric-3"
        />
      </div>

      <section aria-label="Add a monitor">
        <div className="heading section-heading">
          <div>
            <h2>Add a monitor</h2>
            <p>Only public HTTPS endpoints on port 443 are accepted.</p>
          </div>
          <span className="limit-label">{services.length}/10 monitors</span>
        </div>
        <form className="inline" onSubmit={handleAddService} noValidate>
          <input
            aria-label="Service name"
            name="name"
            placeholder="Production API"
            required
            maxLength="80"
          />
          <input
            aria-label="HTTPS URL"
            name="url"
            type="url"
            placeholder="https://example.com"
            required
            maxLength="2048"
          />
          <button type="submit" disabled={loading || services.length >= 10}>
            {loading ? 'Adding…' : '+ Add service'}
          </button>
        </form>
        {services.length >= 10 && (
          <p className="helper" role="note">You have reached the maximum of 10 monitors.</p>
        )}
      </section>

      <section aria-label="Service health">
        <div className="heading section-heading">
          <div>
            <h2>Service health</h2>
            <p>Recent checks and availability for each endpoint.</p>
          </div>
          <input
            className="search-input"
            aria-label="Search services by name"
            placeholder="Search services…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>

        {!dataLoaded && (
          <p className="empty-state" aria-live="polite">Loading services…</p>
        )}

        {dataLoaded && filteredServices.length === 0 && (
          <p className="empty-state">
            {services.length
              ? 'No services match your search.'
              : 'No monitors yet. Add a public HTTPS endpoint to begin.'}
          </p>
        )}

        {filteredServices.map((service) => (
          <ServiceCard
            key={service._id}
            service={service}
            onDelete={handleDelete}
            deleting={deleting}
          />
        ))}
      </section>

      <section aria-label="Incident timeline">
        <div className="heading section-heading">
          <div>
            <h2>Incident timeline</h2>
            <p>Outages are detected and resolved automatically.</p>
          </div>
          <span className="limit-label">{activeIncidents} active</span>
        </div>

        {!dataLoaded && (
          <p className="empty-state" aria-live="polite">Loading incidents…</p>
        )}

        {dataLoaded && incidents.length === 0 && (
          <p className="empty-state">No incidents recorded. All quiet.</p>
        )}

        {incidents.map((incident) => (
          <IncidentRow
            key={incident._id}
            incident={incident}
            onAcknowledge={handleAcknowledge}
            acknowledging={acknowledging}
          />
        ))}
      </section>
    </>
  );
}

function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem('token') || '');
  const [sessionNotice, setSessionNotice] = useState('');

  function handleAuthSuccess(newToken, isRegister) {
    setToken(newToken);
    setSessionNotice(isRegister ? 'Account created. Welcome to CloudPulse!' : '');
  }

  const handleSignOut = useCallback((message = '') => {
    sessionStorage.removeItem('token');
    setToken('');
    setSessionNotice(message);
  }, []);

  return (
    <main>
      {!token ? (
        <>
          <header>
            <div className="brand">◈ CloudPulse <small>/ Infrastructure observability</small></div>
          </header>
          {sessionNotice && <p role="alert" className="error">{sessionNotice}</p>}
          <AuthScreen onSuccess={handleAuthSuccess} />
        </>
      ) : (
        <>
          {sessionNotice && <p role="status" className="notice">{sessionNotice}</p>}
          <Dashboard token={token} onSignOut={handleSignOut} />
        </>
      )}
      <footer>CloudPulse · Monitoring public HTTPS endpoints · Checks retained for 7 days</footer>
    </main>
  );
}

createRoot(document.getElementById('root')).render(<App />);
