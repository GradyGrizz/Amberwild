import UIKit
import WebKit

final class GameViewController: UIViewController, WKNavigationDelegate {
    private let webRoot = Bundle.main.bundleURL.appendingPathComponent("Web", isDirectory: true)
    private var page: URL { webRoot.appendingPathComponent("index.html") }
    private var game: WKWebView?
    private var recoveryView: UIView?

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "LaunchBackground")
        startGame()
    }

    private func startGame() {
        recoveryView?.removeFromSuperview()
        recoveryView = nil
        game?.navigationDelegate = nil
        game?.removeFromSuperview()
        game = nil

        do {
            let bridge = try NativeBridge(page: page, soundFolder: webRoot.appendingPathComponent("sounds"))
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "pioneersSave")
            config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "pioneersAudio")
            config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "pioneersCopyRoomCode")
            config.userContentController.addUserScript(
                WKUserScript(source: try bridge.bootstrapScript(), injectionTime: .atDocumentStart, forMainFrameOnly: true)
            )

            let webView = WKWebView(frame: .zero, configuration: config)
            webView.accessibilityIdentifier = "pioneers-game"
            webView.navigationDelegate = self
            webView.isOpaque = false
            webView.backgroundColor = .clear
            webView.scrollView.backgroundColor = .clear
            webView.scrollView.contentInsetAdjustmentBehavior = .never
            webView.scrollView.bounces = false
            webView.allowsLinkPreview = false
            #if DEBUG
            webView.isInspectable = true
            #endif
            webView.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(webView)
            NSLayoutConstraint.activate([
                webView.topAnchor.constraint(equalTo: view.topAnchor),
                webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
                webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                webView.trailingAnchor.constraint(equalTo: view.trailingAnchor)
            ])
            game = webView
            webView.loadFileURL(page, allowingReadAccessTo: webRoot)
        } catch {
            showRecovery()
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        let isGameEntry = url?.isFileURL == true && url?.standardizedFileURL.path == page.standardizedFileURL.path
        decisionHandler(action.targetFrame?.isMainFrame == true && isGameEntry ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showRecovery()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showRecovery()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        startGame()
    }

    private func showRecovery() {
        guard recoveryView == nil else { return }
        game?.isHidden = true
        let title = UILabel()
        title.text = "Pioneer Lands couldn’t open"
        title.font = .preferredFont(forTextStyle: .title2)
        title.textColor = .white
        title.textAlignment = .center
        title.numberOfLines = 0
        title.adjustsFontForContentSizeCategory = true

        var retryStyle = UIButton.Configuration.filled()
        retryStyle.title = "Try again"
        retryStyle.baseBackgroundColor = UIColor(red: 0.91, green: 0.76, blue: 0.52, alpha: 1)
        retryStyle.baseForegroundColor = view.backgroundColor
        let retry = UIButton(configuration: retryStyle, primaryAction: UIAction { [weak self] _ in
            self?.startGame()
        })

        let stack = UIStackView(arrangedSubviews: [title, retry])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: safe.centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualTo: safe.widthAnchor, constant: -32),
            retry.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
        ])
        recoveryView = stack
    }
}
