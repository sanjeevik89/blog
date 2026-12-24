/* Site behaviour: colour theme toggle, mobile navigation and code copy buttons. */
(function () {
  'use strict';

  var root = document.documentElement;
  var STORAGE_KEY = 'theme';

  function storedTheme() {
    try { return localStorage.getItem(STORAGE_KEY); } catch (e) { return null; }
  }

  function currentTheme() {
    return root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function applyTheme(theme, persist) {
    root.setAttribute('data-theme', theme);
    if (persist) {
      try { localStorage.setItem(STORAGE_KEY, theme); } catch (e) { /* private mode */ }
    }
    var button = document.querySelector('.theme-toggle');
    if (button) {
      var label = 'Switch to ' + (theme === 'dark' ? 'light' : 'dark') + ' theme';
      button.setAttribute('aria-label', label);
      button.setAttribute('title', label);
    }
  }

  function initTheme() {
    applyTheme(currentTheme(), false);

    var button = document.querySelector('.theme-toggle');
    if (button) {
      button.addEventListener('click', function () {
        applyTheme(currentTheme() === 'dark' ? 'light' : 'dark', true);
      });
    }

    // Follow the operating system setting until the visitor picks a theme.
    if (window.matchMedia) {
      var query = window.matchMedia('(prefers-color-scheme: dark)');
      var onChange = function (event) {
        if (!storedTheme()) applyTheme(event.matches ? 'dark' : 'light', false);
      };
      if (query.addEventListener) query.addEventListener('change', onChange);
      else if (query.addListener) query.addListener(onChange);
    }
  }

  function initNav() {
    var header = document.querySelector('.site-header');
    var toggle = document.querySelector('.nav-toggle');
    if (!header || !toggle) return;

    function setOpen(open) {
      header.classList.toggle('nav-open', open);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    }

    toggle.addEventListener('click', function () {
      setOpen(!header.classList.contains('nav-open'));
    });

    Array.prototype.forEach.call(header.querySelectorAll('.nav-links a'), function (link) {
      link.addEventListener('click', function () { setOpen(false); });
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && header.classList.contains('nav-open')) {
        setOpen(false);
        toggle.focus();
      }
    });
  }

  function initCopyButtons() {
    if (!navigator.clipboard) return;
    var blocks = document.querySelectorAll('.prose div.highlighter-rouge, .prose figure.highlight');

    Array.prototype.forEach.call(blocks, function (block) {
      var code = block.querySelector('pre code') || block.querySelector('pre');
      if (!code) return;

      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'copy-button';
      button.textContent = 'Copy';
      button.setAttribute('aria-label', 'Copy code to clipboard');

      button.addEventListener('click', function () {
        navigator.clipboard.writeText(code.innerText.replace(/\n$/, '')).then(function () {
          button.textContent = 'Copied';
          button.classList.add('is-copied');
          setTimeout(function () {
            button.textContent = 'Copy';
            button.classList.remove('is-copied');
          }, 2000);
        }, function () {
          button.textContent = 'Press Ctrl+C';
        });
      });

      block.appendChild(button);
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    initTheme();
    initNav();
    initCopyButtons();
  });
})();
