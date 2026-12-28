import React from "react";
import ReactDOM from "react-dom/client";
import App, { AdminPage } from "./App.jsx";
import CustomerPage from "./CustomerPage.jsx";
import "./styles.css";

const path = window.location.pathname.replace(/\/+$/, "");
const Page = path === "/admin" ? AdminPage : ["/account", "/login", "/register"].includes(path) ? CustomerPage : App;

ReactDOM.createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <Page />
  </React.StrictMode>,
);
